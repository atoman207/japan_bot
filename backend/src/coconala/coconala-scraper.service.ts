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
  COCONALA_CATEGORIES,
  CoconalaCategoryDef,
  findCoconalaCategory,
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
export class CoconalaScraperService implements OnApplicationBootstrap {
  private readonly logger = new Logger(CoconalaScraperService.name);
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
    this.logger.log('bootstrap: seeding Coconala categories');
    for (const cat of COCONALA_CATEGORIES) {
      try {
        await this.runOnce(cat.slug, { silentSlack: true });
      } catch (err) {
        this.logger.warn(`bootstrap: ${cat.slug} seed failed: ${(err as Error).message}`);
      }
    }
    this.bootstrapping = false;
    this.logger.log('bootstrap: Coconala seed complete');
  }

  getStatus() {
    return {
      running: this.inFlight.size > 0,
      runningCategories: [...this.inFlight],
      cron: 'each category once/min, started 20s apart (system :00, web :20, ai :40)',
      categories: COCONALA_CATEGORIES,
      lastRuns: this.lastRuns,
    };
  }

  // Each Coconala category runs once per minute, the three started 20s apart:
  //   system → :00, web → :20, ai → :40
  @Cron('0 * * * * *')
  scheduledSystem() { return this.scheduled('system'); }
  @Cron('20 * * * * *')
  scheduledWeb() { return this.scheduled('web'); }
  @Cron('40 * * * * *')
  scheduledAi() { return this.scheduled('ai'); }

  private async scheduled(slug: string) {
    if (this.bootstrapping) return;
    try {
      await this.runOnce(slug);
    } catch (err) {
      this.logger.error(`scheduled Coconala scrape ${slug} failed: ${(err as Error).message}`);
    }
  }

  async runOnce(
    slug = 'system',
    opts: { silentSlack?: boolean } = {},
  ): Promise<LastRun> {
    if (this.inFlight.has(slug)) {
      return this.lastRuns[slug] ?? { at: new Date().toISOString(), category: slug, inserted: 0, total: 0 };
    }
    const category = findCoconalaCategory(slug);
    if (!category) throw new Error(`unknown Coconala category "${slug}"`);

    this.inFlight.add(slug);
    const startedAt = new Date();
    try {
      const rows = await this.fetchPage(category);

      // Coconala rule (per spec): treat tasks with NO price AND tasks whose
      // budget is >= 50,000 as eligible. Tasks with a stated price below
      // 50,000 (e.g. "5千円未満") are dropped.
      const minPrice = Number(this.config.get('COCONALA_MIN_PRICE_JPY') ?? 50_000);
      const blockedEntries = await this.blockListSvc.listNormalised('coconala').catch(() => [] as string[]);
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
        // Keep no-price tasks; drop tasks with a stated price below the floor.
        if (r.price != null && r.price < minPrice) return false;
        if (isBlocked(r.client_name)) return false;
        return true;
      });

      const droppedLowPrice = rows.filter((r) => r.price != null && r.price < minPrice).length;
      if (droppedLowPrice > 0) {
        this.logger.log(`filtered out ${droppedLowPrice} low-price Coconala tasks (<${minPrice}¥)`);
      }

      let newOnes: UpsertTaskInput[];
      if (opts.silentSlack) {
        newOnes = eligible;
        const seedIds = eligible.map((r) => r.external_id).filter(Boolean);
        if (seedIds.length > 0) {
          await this.supabase.client
            .from('coconala_seen_tasks')
            .upsert(seedIds.map((id) => ({ external_id: id, outcome: 'seed_skipped' })), {
              onConflict: 'external_id',
              ignoreDuplicates: true,
            });
        }
      } else {
        const inTasks = await this.tasksSvc.getExistingExternalIds(category.slug, 'coconala');
        const externalIds = eligible.map((r) => r.external_id).filter(Boolean);
        let inSeen = new Set<string>();
        if (externalIds.length > 0) {
          const { data } = await this.supabase.client
            .from('coconala_seen_tasks')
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

      const { inserted, total } = await this.tasksSvc.upsertMany(newOnes, 'coconala');
      const pruned = await this.tasksSvc.pruneCategory(category.slug, 10, 'coconala');

      if (inserted.length > 0 && !opts.silentSlack) {
        void this.slack
          .notifyNewTasks(inserted as TaskRow[], 'coconala')
          .catch((err) => this.logger.warn(`slack notify failed: ${(err as Error).message}`));
      }

      const autoGen = this.config.get<string>('AUTO_GENERATE_PROPOSALS') === 'true';
      if (autoGen && inserted.length > 0 && !opts.silentSlack) {
        void this.draftProposalsAsync(inserted as TaskRow[])
          .catch((err) => this.logger.warn(`Coconala draft proposals failed: ${(err as Error).message}`));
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
        .from('coconala_seen_tasks')
        .select('external_id')
        .in('external_id', externalIds);
      if (error) return;
      alreadySeen = new Set((data ?? []).map((r: any) => r.external_id));
    }
    const fresh = tasks.filter((t) => !alreadySeen.has(t.external_id ?? ''));
    if (fresh.length === 0) return;

    const inserts = fresh.map((t) => ({ external_id: t.external_id, outcome: 'generating' }));
    await this.supabase.client
      .from('coconala_seen_tasks')
      .upsert(inserts, { onConflict: 'external_id', ignoreDuplicates: true });

    await Promise.allSettled(
      fresh.map(async (t) => {
        try { await this.generator.generateForTask(t); } catch {}
      }),
    );
  }

  private async fetchPage(category: CoconalaCategoryDef): Promise<UpsertTaskInput[]> {
    this.logger.log(`GET ${category.url}`);
    const html = await this.browserSvc.fetchHtml(category.url, {
      waitFor: '.c-searchItem, a.c-searchItem_detailLink',
      timeoutMs: 30_000,
    });
    return this.parseHtml(html, category);
  }

  /**
   * Parser matched against the live Coconala request-listing markup
   * (2026-05): each request is a `.c-searchItemWrapper` containing a
   * `.c-searchItem`. Budget is shown with 千/万 units and qualifiers like
   * "未満" (under) / "〜" (range), parsed by `parseCoconalaBudget`.
   */
  private parseHtml(html: string, category: CoconalaCategoryDef): UpsertTaskInput[] {
    const $ = cheerio.load(html);
    const rows = new Map<string, UpsertTaskInput>();

    $('.c-searchItemWrapper').each((_, el) => {
      const card = $(el);

      // The detail link carries the canonical /requests/<id> URL.
      const href =
        card.find('a.c-searchItem_detailLink').first().attr('href') ||
        card.find('.c-itemInfo_title a').first().attr('href') ||
        '';
      const m = href.match(/\/requests\/(\d+)/);
      if (!m) return;
      const externalId = `co_${m[1]}`;
      if (rows.has(externalId)) return;

      const absoluteUrl = `https://coconala.com/requests/${m[1]}`;

      const title =
        card.find('.c-itemInfo_title a').first().text().trim() ||
        card.find('.c-itemInfo_title').first().text().trim() ||
        `Coconala request ${m[1]}`;

      const description =
        card.find('.c-itemInfo_description').first().text().trim().slice(0, 4000) || undefined;

      // Budget: e.g. "5千円未満", "5万円〜10万円", "予算なし".
      const budgetRaw = card.find('.d-requestBudget').first().text().replace(/\s+/g, ' ').trim();
      const { price, budgetText } = parseCoconalaBudget(budgetRaw);

      // Client name + profile URL.
      const clientLink = card.find('.c-itemInfoUser_name a').first();
      const clientName = clientLink.text().trim() || undefined;
      const clientHref = clientLink.attr('href');
      const clientUrl = clientHref
        ? (clientHref.startsWith('http') ? clientHref : `https://coconala.com${clientHref}`)
        : undefined;

      // Avatar (often lazy-loaded; src may be empty — fall back to data-src).
      const imgEl = card.find('.c-itemInfoUser_icon img').first();
      const avatarRaw = imgEl.attr('data-src') || imgEl.attr('src') || undefined;
      const clientAvatarUrl = avatarRaw && avatarRaw.trim() && !avatarRaw.startsWith('data:')
        ? (avatarRaw.startsWith('//') ? `https:${avatarRaw}` : avatarRaw)
        : undefined;

      // Applicant count.
      const appText = card.find('.c-itemTileLine_emphasis-proposalCount').first().text().trim();
      const applicationCount = appText ? Number(appText.replace(/[^\d]/g, '')) : undefined;

      // Remaining days: "あと1日" + "（5月29日まで）".
      const daysNum = card.find('.c-itemTileLine_emphasis-remainingDays').first().text().trim();
      const deadlineDays = daysNum ? Number(daysNum.replace(/[^\d]/g, '')) : undefined;
      const deadlineDate = card.find('.c-itemTileLine_remainingDate').first().text().replace(/\s+/g, '').trim();
      const deadlineText = daysNum
        ? `あと${daysNum}日${deadlineDate ? ' ' + deadlineDate : ''}`
        : (deadlineDate || undefined);

      // Posted time: the title attr holds the absolute datetime.
      const postedTitle = card.find('.c-itemInfoUser_created span[title]').attr('title');
      const postedAt = parseCoconalaPostedAt(postedTitle) ?? new Date().toISOString();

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
        deadline_days: Number.isFinite(deadlineDays) ? deadlineDays : undefined,
        deadline_text: deadlineText,
        is_new: false,
        posted_at: postedAt,
      });
    });

    const out = [...rows.values()];
    this.logger.log(`parsed ${out.length} Coconala tasks from ${category.slug}`);
    return out;
  }
}

/**
 * Parse a Coconala budget string into a numeric yen value + display text.
 * Handles the site's compact units:
 *   "5千円未満"        → 5,000   (千 = 1,000)
 *   "5万円〜10万円"     → 100,000 (万 = 10,000; takes the high end)
 *   "100,000円"        → 100,000
 *   "予算なし" / "" / "要相談" → undefined price (no budget stated)
 * Returns `price: undefined` when no numeric budget is present — the caller
 * treats no-price tasks as eligible per the Coconala spec.
 */
export function parseCoconalaBudget(raw: string): { price?: number; budgetText?: string } {
  if (!raw) return {};
  const text = raw.normalize('NFKC').replace(/\s+/g, '');
  if (!text || /予算なし|要相談|未定|見積り希望|見積もり希望/.test(text)) {
    return { budgetText: text || undefined };
  }

  const values: number[] = [];
  // "5万" / "10.5万" → ×10,000
  for (const mm of text.matchAll(/([\d,.]+)\s*万/g)) {
    const n = Number(mm[1].replace(/,/g, '')) * 10_000;
    if (Number.isFinite(n) && n > 0) values.push(n);
  }
  // "5千" → ×1,000
  for (const mm of text.matchAll(/([\d,.]+)\s*千/g)) {
    const n = Number(mm[1].replace(/,/g, '')) * 1_000;
    if (Number.isFinite(n) && n > 0) values.push(n);
  }
  // Plain "100,000円" amounts (avoid double-counting 万/千 which are stripped
  // of a trailing 円 — those matched above; here we catch bare 円 figures).
  for (const mm of text.matchAll(/([\d,]{3,})円/g)) {
    const n = Number(mm[1].replace(/,/g, ''));
    if (Number.isFinite(n) && n > 0) values.push(n);
  }

  if (values.length === 0) return { budgetText: text };

  // "未満" (under N) means the budget ceiling is N — use it as the price so
  // the <50k filter treats "5千円未満" (≈5,000) as below the floor.
  const price = Math.max(...values);
  return { price, budgetText: raw.trim() };
}

/** Convert Coconala's "2026年5月26日 火曜日 09:59" title into an ISO string. */
function parseCoconalaPostedAt(title?: string | null): string | undefined {
  if (!title) return undefined;
  const m = title.match(/(\d{4})年(\d{1,2})月(\d{1,2})日.*?(\d{1,2}):(\d{2})/);
  if (!m) return undefined;
  const [, y, mo, d, h, mi] = m;
  const date = new Date(
    Number(y), Number(mo) - 1, Number(d), Number(h), Number(mi),
  );
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
}
