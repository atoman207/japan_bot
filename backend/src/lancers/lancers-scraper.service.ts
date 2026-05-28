import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Cron } from '@nestjs/schedule';
import * as cheerio from 'cheerio';

import { TasksService, TaskRow, UpsertTaskInput } from '../tasks/tasks.service';
import { ProposalGeneratorService } from '../proposals/proposal-generator.service';
import { SupabaseService } from '../supabase/supabase.service';
import { BrowserService } from '../browser/browser.service';
import { BlockListService } from '../block-list/block-list.service';
import { SlackService } from '../notifications/slack.service';
import {
  LANCERS_CATEGORIES,
  LancersCategoryDef,
  findLancersCategory,
} from './categories';

type LastRun = {
  at: string;
  category: string;
  inserted: number;
  total: number;
  pruned?: number;
  error?: string;
};

@Injectable()
export class LancersScraperService implements OnApplicationBootstrap {
  private readonly logger = new Logger(LancersScraperService.name);
  private readonly inFlight = new Set<string>();
  private readonly lastRuns: Record<string, LastRun> = {};
  private bootstrapping = true;

  constructor(
    private readonly config: ConfigService,
    private readonly tasksSvc: TasksService,
    private readonly generator: ProposalGeneratorService,
    private readonly supabase: SupabaseService,
    private readonly browserSvc: BrowserService,
    private readonly blockListSvc: BlockListService,
    private readonly slack: SlackService,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    void this.seedAllCategories();
  }

  private async seedAllCategories(): Promise<void> {
    this.logger.log('bootstrap: seeding Lancers categories');
    for (const cat of LANCERS_CATEGORIES) {
      try {
        await this.runOnce(cat.slug, { silentSlack: true });
      } catch (err) {
        this.logger.warn(`bootstrap: ${cat.slug} seed failed: ${(err as Error).message}`);
      }
    }
    this.bootstrapping = false;
    this.logger.log('bootstrap: Lancers seed complete');
  }

  getStatus() {
    return {
      running: this.inFlight.size > 0,
      runningCategories: [...this.inFlight],
      cron: 'each category every 30s, the two 15s apart (system :00/:30, web :15/:45)',
      categories: LANCERS_CATEGORIES,
      lastRuns: this.lastRuns,
    };
  }

  // Each Lancers category runs every 30 seconds, the two categories offset
  // by 15s so they never start at the same instant:
  //   system → :00 and :30, web → :15 and :45
  @Cron('0,30 * * * * *')
  scheduledSystem() { return this.scheduled('system'); }
  @Cron('15,45 * * * * *')
  scheduledWeb() { return this.scheduled('web'); }

  private async scheduled(slug: string) {
    if (this.bootstrapping) return;
    try {
      await this.runOnce(slug);
    } catch (err) {
      this.logger.error(`scheduled Lancers scrape ${slug} failed: ${(err as Error).message}`);
    }
  }

  async runOnce(
    slug = 'system',
    opts: { silentSlack?: boolean } = {},
  ): Promise<LastRun> {
    if (this.inFlight.has(slug)) {
      return this.lastRuns[slug] ?? { at: new Date().toISOString(), category: slug, inserted: 0, total: 0 };
    }
    const category = findLancersCategory(slug);
    if (!category) throw new Error(`unknown Lancers category "${slug}"`);

    this.inFlight.add(slug);
    const startedAt = new Date();
    try {
      const rows = await this.fetchPage(category);

      const minPrice = Number(this.config.get('LANCERS_MIN_PRICE_JPY') ?? 50_000);
      const blockedEntries = await this.blockListSvc.listNormalised('lancers').catch(() => [] as string[]);
      const isBlocked = (name: string | null | undefined): boolean => {
        if (!name) return false;
        const needle = BlockListService.normaliseName(name);
        if (!needle) return false;
        for (const entry of blockedEntries) {
          if (needle.includes(entry) || entry.includes(needle)) return true;
        }
        return false;
      };

      const eligible = rows.filter((r) => {
        if (r.price != null && r.price < minPrice) return false;
        if (isBlocked(r.client_name)) return false;
        return true;
      });

      let newOnes: UpsertTaskInput[];
      if (opts.silentSlack) {
        newOnes = eligible;
        const seedIds = eligible.map((r) => r.external_id).filter(Boolean);
        if (seedIds.length > 0) {
          await this.supabase.client
            .from('lancers_seen_tasks')
            .upsert(seedIds.map((id) => ({ external_id: id, outcome: 'seed_skipped' })), {
              onConflict: 'external_id',
              ignoreDuplicates: true,
            });
        }
      } else {
        const inTasks = await this.tasksSvc.getExistingExternalIds(category.slug, 'lancers');
        const externalIds = eligible.map((r) => r.external_id).filter(Boolean);
        let inSeen = new Set<string>();
        if (externalIds.length > 0) {
          const { data } = await this.supabase.client
            .from('lancers_seen_tasks')
            .select('external_id')
            .in('external_id', externalIds);
          inSeen = new Set((data ?? []).map((r: any) => r.external_id));
        }
        newOnes = eligible.filter((r) => !inTasks.has(r.external_id) && !inSeen.has(r.external_id));
        if (newOnes.length === 0) {
          const result: LastRun = { at: startedAt.toISOString(), category: slug, inserted: 0, total: rows.length };
          this.lastRuns[slug] = result;
          return result;
        }
      }

      const { inserted, total } = await this.tasksSvc.upsertMany(newOnes, 'lancers');
      const pruned = await this.tasksSvc.pruneCategory(category.slug, 10, 'lancers');

      if (inserted.length > 0 && !opts.silentSlack) {
        void this.slack
          .notifyNewTasks(inserted as TaskRow[], 'lancers')
          .catch((err) => this.logger.warn(`slack notify failed: ${(err as Error).message}`));
      }

      const autoGen = this.config.get<string>('AUTO_GENERATE_PROPOSALS') === 'true';
      if (autoGen && inserted.length > 0 && !opts.silentSlack) {
        void this.draftProposalsAsync(inserted as TaskRow[])
          .catch((err) => this.logger.warn(`Lancers draft proposals failed: ${(err as Error).message}`));
      }

      const result: LastRun = {
        at: startedAt.toISOString(),
        category: slug,
        inserted: inserted.length,
        total,
        pruned,
      };
      this.lastRuns[slug] = result;
      return result;
    } catch (err) {
      const message = (err as Error).message;
      const result: LastRun = { at: startedAt.toISOString(), category: slug, inserted: 0, total: 0, error: message };
      this.lastRuns[slug] = result;
      throw err;
    } finally {
      this.inFlight.delete(slug);
    }
  }

  private async draftProposalsAsync(tasks: TaskRow[]): Promise<void> {
    const externalIds = tasks.map((t) => t.external_id).filter(Boolean);
    let alreadySeen = new Set<string>();
    if (externalIds.length > 0) {
      const { data, error } = await this.supabase.client
        .from('lancers_seen_tasks')
        .select('external_id')
        .in('external_id', externalIds);
      if (error) return;
      alreadySeen = new Set((data ?? []).map((r: any) => r.external_id));
    }
    const fresh = tasks.filter((t) => !alreadySeen.has(t.external_id ?? ''));
    if (fresh.length === 0) return;

    const inserts = fresh.map((t) => ({ external_id: t.external_id, outcome: 'generating' }));
    await this.supabase.client
      .from('lancers_seen_tasks')
      .upsert(inserts, { onConflict: 'external_id', ignoreDuplicates: true });

    await Promise.allSettled(
      fresh.map(async (t) => {
        try { await this.generator.generateForTask(t); } catch {}
      }),
    );
  }

  private async fetchPage(category: LancersCategoryDef): Promise<UpsertTaskInput[]> {
    this.logger.log(`GET ${category.url}`);
    const html = await this.browserSvc.fetchHtml(category.url, {
      waitFor: '.p-search-job-media, a[href*="/work/detail/"]',
      timeoutMs: 30_000,
    });
    return this.parseHtml(html, category);
  }

  /**
   * Parser matched against the live Lancers listing markup (2026-05):
   * each job is a `.p-search-job-media` card. Selectors are based on the
   * actual class names so the extracted price/client/avatar/deadline are
   * accurate rather than best-effort guesses.
   */
  private parseHtml(html: string, category: LancersCategoryDef): UpsertTaskInput[] {
    const $ = cheerio.load(html);
    const rows = new Map<string, UpsertTaskInput>();

    $('.p-search-job-media').each((_, el) => {
      const card = $(el);

      const titleLink = card.find('a.p-search-job-media__title').first();
      const href = titleLink.attr('href') ?? '';
      const m = href.match(/\/work\/detail\/(\d+)/);
      if (!m) return;
      const externalId = `lan_${m[1]}`;
      if (rows.has(externalId)) return;

      const absoluteUrl = `https://www.lancers.jp/work/detail/${m[1]}`;

      // Title text excludes the NEW/PR tag <ul>; pull only the trailing text.
      const title =
        titleLink.clone().children('ul').remove().end().text().trim() ||
        titleLink.text().trim() ||
        `Lancers job ${m[1]}`;

      const isNew = card.find('.p-search-job-media__tag--new').length > 0;

      // Description: the job-body .c-media__description (NOT the tag-list one,
      // which carries 本人確認/評価 badges). Pick the one without a child <ul>.
      let description: string | undefined;
      card.find('.c-media__description').each((_i, d) => {
        if (description) return;
        const $d = $(d);
        if ($d.find('ul.p-search-job-media__tag-lists').length > 0) return;
        const text = $d.text().trim();
        if (text) description = text.slice(0, 4000);
      });

      // Price: the .p-search-job-media__price block holds one or two
      // .p-search-job-media__number spans (range low~high).
      const priceBlock = card.find('.p-search-job-media__price').first();
      const priceNums: number[] = [];
      priceBlock.find('.p-search-job-media__number').each((_i, n) => {
        const v = Number($(n).text().replace(/[^\d]/g, ''));
        if (Number.isFinite(v) && v > 0) priceNums.push(v);
      });
      const price = priceNums.length > 0 ? Math.max(...priceNums) : undefined;
      const unit = priceBlock.text().replace(/\s+/g, ' ').trim();
      const budgetText = unit || undefined;

      // Deadline: "あと4日" in __time-remaining.
      const deadlineText =
        card.find('.p-search-job-media__time-remaining').first().text().trim() || undefined;
      const deadlineDaysMatch = deadlineText?.match(/(\d+)/);
      const deadlineDays = deadlineDaysMatch ? Number(deadlineDaysMatch[1]) : undefined;

      // Client name + profile URL from the avatar note.
      const clientLink = card.find('.p-search-job-media__avatar-note a').first();
      const clientName = clientLink.text().trim() || undefined;
      const clientHref = clientLink.attr('href');
      const clientUrl = clientHref
        ? (clientHref.startsWith('http') ? clientHref : `https://www.lancers.jp${clientHref}`)
        : undefined;

      // Avatar image.
      const imgEl = card.find('.c-avatar__image').first();
      const avatarRaw = imgEl.attr('src') ?? imgEl.attr('data-src');
      const clientAvatarUrl = avatarRaw && !avatarRaw.startsWith('data:')
        ? (avatarRaw.startsWith('//') ? `https:${avatarRaw}` : avatarRaw)
        : undefined;

      // Applicants: 当選者数 / 募集人数. We surface the awarded count (当選者数)
      // as application_count — the first __propose-number in the block.
      const proposeNum = card
        .find('.p-search-job-media__proposals .p-search-job-media__propose-number')
        .first()
        .text()
        .trim();
      const applicationCount = proposeNum ? Number(proposeNum.replace(/[^\d]/g, '')) : undefined;

      rows.set(externalId, {
        external_id: externalId,
        url: absoluteUrl,
        title: title.slice(0, 500),
        description,
        category_slug: category.slug,
        payment_type: 'fixed_price',
        budget_text: budgetText,
        price,
        client_name: clientName,
        client_url: clientUrl,
        client_avatar_url: clientAvatarUrl,
        application_count: Number.isFinite(applicationCount) ? applicationCount : undefined,
        deadline_days: deadlineDays,
        deadline_text: deadlineText,
        is_new: isNew,
        posted_at: new Date().toISOString(),
      });
    });

    const out = [...rows.values()];
    this.logger.log(`parsed ${out.length} Lancers tasks from ${category.slug}`);
    return out;
  }
}
