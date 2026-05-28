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
import { CATEGORIES, CategoryDef, categoryUrl, findCategory } from './categories';

type LastRun = {
  at: string;
  category: string;
  inserted: number;
  total: number;
  pruned?: number;
  error?: string;
};

@Injectable()
export class ScraperService implements OnApplicationBootstrap {
  private readonly logger = new Logger(ScraperService.name);
  /** Currently in-flight category slugs. Per-category so the 12s stagger
   *  fires every category exactly on schedule even if a previous one is
   *  still scraping. Categories operate on disjoint DB rows (different
   *  category_slug + different external_ids), so parallel execution is
   *  safe. The BrowserService creates a new context per request. */
  private readonly inFlight = new Set<string>();
  /** Most recent finished run, keyed by category slug. */
  private readonly lastRuns: Record<string, LastRun> = {};
  /** True until the bootstrap seed completes — used by runOnce() to know
   *  whether the new-task Slack notification should be suppressed. */
  private bootstrapping = true;

  /**
   * On backend start, seed all 5 categories silently:
   *   - Pull up to 10 most-recent matching tasks per category.
   *   - Insert them into the DB so the dashboard is populated.
   *   - Prime seen_tasks with every eligible external_id seen at boot
   *     (in scraper runOnce, the silent-seed branch) so subsequent cron
   *     ticks treat them as already-known and never re-notify.
   *
   * IMPORTANT (spec): we DO NOT bid on the seeded tasks. They are
   * display-only. Only tasks that first appear on a per-minute cron tick
   * AFTER bootstrap completes are auto-generated and submitted to
   * CrowdWorks. This prevents the system from bidding on pre-existing
   * postings the operator hasn't reviewed yet. Operators can still bid
   * on a seeded task by clicking "Generate bid" on the dashboard.
   */
  async onApplicationBootstrap(): Promise<void> {
    void this.seedAllCategories();
  }

  private async seedAllCategories(): Promise<void> {
    this.logger.log(
      'bootstrap: seeding 5 categories (display-only, no Slack, no auto-bid)',
    );
    for (const cat of CATEGORIES) {
      try {
        await this.runOnce(cat.slug, { silentNewTaskSlack: true });
      } catch (err) {
        this.logger.warn(
          `bootstrap: ${cat.slug} seed failed: ${(err as Error).message}`,
        );
      }
    }
    this.bootstrapping = false;
    this.logger.log(
      'bootstrap: seed complete — per-minute cron will now auto-bid on genuinely-new tasks only',
    );
  }

  constructor(
    private readonly config: ConfigService,
    private readonly tasksSvc: TasksService,
    private readonly generator: ProposalGeneratorService,
    private readonly supabase: SupabaseService,
    private readonly browserSvc: BrowserService,
    private readonly blockListSvc: BlockListService,
    private readonly slack: SlackService,
  ) {}

  getStatus() {
    return {
      running: this.inFlight.size > 0,
      runningCategories: [...this.inFlight],
      cron: 'every minute, 12s stagger per category (00, 12, 24, 36, 48)',
      categories: CATEGORIES,
      lastRuns: this.lastRuns,
    };
  }

  // ----- Scheduled crons --------------------------------------------------
  // Five separate cron expressions, one per category. The seconds field
  // (first position in the 6-field cron syntax used by @nestjs/schedule)
  // staggers each category by 12s so they run serially within each minute.

  @Cron('0 * * * * *')
  scheduledSystem()   { return this.scheduled('system'); }
  @Cron('12 * * * * *')
  scheduledAi()       { return this.scheduled('ai'); }
  @Cron('24 * * * * *')
  scheduledHomepage() { return this.scheduled('homepage'); }
  @Cron('36 * * * * *')
  scheduledEc()       { return this.scheduled('ec'); }
  @Cron('48 * * * * *')
  scheduledMobile()   { return this.scheduled('mobile'); }

  private async scheduled(slug: string) {
    // Cron-driven scrapes always get the normal flow: any genuinely-new
    // task (external_id not seen in the DB before) fires the Slack
    // new-task notification.
    //
    // Skip during the bootstrap seed window so we don't double-scrape a
    // category, and so a cron-fired scrape doesn't accidentally send the
    // new-task notification during the silent seed phase.
    if (this.bootstrapping) {
      this.logger.log(`cron ${slug}: skipped — bootstrap seed still in progress`);
      return;
    }
    try {
      await this.runOnce(slug);
    } catch (err) {
      this.logger.error(`scheduled scrape ${slug} failed: ${(err as Error).message}`);
    }
  }

  async runOnce(
    slug = 'system',
    opts: { silentNewTaskSlack?: boolean } = {},
  ): Promise<LastRun> {
    // Skip *only* if THIS category is already running. Other categories
    // can still proceed in parallel — the 12s stagger is meant to be
    // strict on START time, not to serialise everything.
    if (this.inFlight.has(slug)) {
      this.logger.warn(`runOnce(${slug}) skipped — previous run still in flight`);
      return this.lastRuns[slug] ?? {
        at: new Date().toISOString(), category: slug, inserted: 0, total: 0,
      };
    }
    const category = findCategory(slug);
    if (!category) throw new Error(`unknown category "${slug}"`);

    this.inFlight.add(slug);
    const startedAt = new Date();
    try {
      const rows = await this.fetchPage(categoryUrl(category), category);

      // Display rules:
      //   1. price >= MIN_PRICE_JPY (default 50,000) OR price unspecified
      //   2. client_name is NOT matched by the block_list table (bidirectional
      //      substring match on normalised names — see BlockListService).
      const minPrice = Number(this.config.get('MIN_PRICE_JPY') ?? 50_000);

      const blockedEntries = await this.blockListSvc
        .listNormalised()
        .catch(() => [] as string[]);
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

      const droppedPrice = rows.filter((r) => r.price != null && r.price < minPrice).length;
      const droppedBlocked = rows.filter((r) => isBlocked(r.client_name)).length;
      if (droppedPrice > 0) this.logger.log(`filtered out ${droppedPrice} low-price tasks (<${minPrice}¥)`);
      if (droppedBlocked > 0) {
        const sample = rows
          .filter((r) => isBlocked(r.client_name))
          .slice(0, 3)
          .map((r) => r.client_name)
          .join(', ');
        this.logger.log(
          `filtered out ${droppedBlocked} tasks from blocked clients ` +
            `(matched: ${blockedEntries.length} entries; e.g. ${sample})`,
        );
      }

      // ------------------------------------------------------------------
      // Newer-than-DB-latest cursor (per spec):
      //   - Listings are ordered newest-first by &order=new
      //   - external_id is a monotonically-increasing CrowdWorks job id
      //   - Take only rows whose external_id > dbLatest (numerically)
      //   - If the top row matches dbLatest, NO new tasks: stop here
      //
      // On the silent bootstrap pass we bypass the cursor so the initial
      // seed picks up all 10 most-recent matching tasks per category. From
      // then on every scrape is incremental.
      // ------------------------------------------------------------------
      // Newness check (per spec):
      //   A scraped task is "new" iff its external_id is NOT in the
      //   tasks table AND NOT in seen_tasks. The seen_tasks tombstone is
      //   primed at boot with EVERY eligible external_id visible during
      //   the seed pass — including the ones beyond the 10-per-category
      //   cap that didn't make it into the tasks table. That way the
      //   next cron tick only treats genuinely-newer posts as new, not
      //   "leftovers the seed couldn't fit."
      //
      // On the silent bootstrap pass we bypass the newness check so the
      // initial seed picks up the 10 most-recent matching tasks.
      // ------------------------------------------------------------------
      let newOnes: UpsertTaskInput[];
      if (opts.silentNewTaskSlack) {
        newOnes = eligible;
        this.logger.log(
          `bootstrap seed: ${eligible.length} eligible ${category.slug} task(s) (newness bypassed)`,
        );

        // Prime seen_tasks with every eligible external_id we saw at boot,
        // so subsequent cron ticks don't re-discover them as "new" and
        // spam Slack. We mark them as 'seed_skipped' to distinguish them
        // from rows we actually bid on.
        const seedIds = eligible
          .map((r) => r.external_id)
          .filter((id): id is string => !!id);
        if (seedIds.length > 0) {
          const seedRows = seedIds.map((id) => ({
            external_id: id,
            outcome: 'seed_skipped',
          }));
          const { error: seedErr } = await this.supabase.client
            .from('seen_tasks')
            .upsert(seedRows, {
              onConflict: 'external_id',
              ignoreDuplicates: true,
            });
          if (seedErr) {
            this.logger.warn(
              `bootstrap seed: seen_tasks prime failed for ${category.slug}: ${seedErr.message}`,
            );
          } else {
            this.logger.log(
              `bootstrap seed: primed seen_tasks with ${seedIds.length} ${category.slug} external_id(s)`,
            );
          }
        }
      } else {
        // Steady-state cron tick.
        const inTasks = await this.tasksSvc.getExistingExternalIds(category.slug);
        const externalIds = eligible
          .map((r) => r.external_id)
          .filter((id): id is string => !!id);

        let inSeen = new Set<string>();
        if (externalIds.length > 0) {
          const { data, error } = await this.supabase.client
            .from('seen_tasks')
            .select('external_id')
            .in('external_id', externalIds);
          if (error) {
            // FAIL-SAFE: if we can't read seen_tasks we can't dedupe
            // reliably. Skip this tick rather than spam Slack.
            this.logger.error(
              `${category.slug}: seen_tasks lookup failed (${error.message}); ` +
                `skipping cycle to avoid duplicate notifications`,
            );
            return {
              at: startedAt.toISOString(),
              category: category.slug,
              inserted: 0,
              total: rows.length,
              error: error.message,
            };
          }
          inSeen = new Set((data ?? []).map((r: any) => r.external_id as string));
        }

        newOnes = eligible.filter(
          (r) => !inTasks.has(r.external_id) && !inSeen.has(r.external_id),
        );
        if (newOnes.length === 0) {
          // Break down WHY no new tasks. The previous "all already known"
          // log line collapsed three different rejection reasons into one
          // and made it impossible to diagnose missing tasks. Now we
          // count tasks blocked by each guard separately and emit the
          // top eligible-but-blocked external_ids so the operator can
          // verify against the live CrowdWorks listing.
          const blockedByTasks = eligible.filter((r) => inTasks.has(r.external_id));
          const blockedBySeen = eligible.filter(
            (r) => !inTasks.has(r.external_id) && inSeen.has(r.external_id),
          );
          // Sample the top 5 eligible external_ids so we can confirm
          // they match what the operator sees on CrowdWorks's listing
          // page. If a brand-new post is missing from this list, the
          // scraper's parser is at fault. If it IS in the list but
          // blocked, we know which guard.
          const sample = eligible
            .slice(0, 5)
            .map((r) => {
              const flag = inTasks.has(r.external_id)
                ? 'in-tasks'
                : inSeen.has(r.external_id)
                  ? 'in-seen'
                  : 'NEW?';
              return `${r.external_id}(${flag})`;
            })
            .join(' ');
          this.logger.log(
            `${category.slug}: all ${eligible.length} eligible already known ` +
              `(${blockedByTasks.length} in tasks, ${blockedBySeen.length} in seen_tasks). ` +
              `Top 5: ${sample}`,
          );
          const result: LastRun = {
            at: startedAt.toISOString(),
            category: category.slug,
            inserted: 0,
            total: rows.length,
          };
          this.lastRuns[category.slug] = result;
          return result;
        }
        this.logger.log(
          `${category.slug}: ${newOnes.length} genuinely-new task(s) ` +
            `(${inTasks.size} in tasks DB, ${inSeen.size} in seen_tasks for this batch)`,
        );
      }

      const { inserted, total } = await this.tasksSvc.upsertMany(newOnes);
      const pruned = await this.tasksSvc.pruneCategory(category.slug, 10);

      // Fan-out a Slack notification for each newly-inserted task (category,
      // price, client name, client avatar). Fire-and-forget — never blocks
      // the scrape and never throws back into this try/catch.
      // BOOTSTRAP RULE: on the first-launch seed pass we deliberately
      // suppress this notification ("do not send a notification on first
      // launch"). The bid-sent Slack notification still fires later, when
      // the catch-up bidder actually submits to CrowdWorks.
      if (inserted.length > 0 && !opts.silentNewTaskSlack) {
        void this.slack
          .notifyNewTasks(inserted as TaskRow[])
          .catch((err) =>
            this.logger.warn(`slack notify failed: ${(err as Error).message}`),
          );
      } else if (inserted.length > 0 && opts.silentNewTaskSlack) {
        this.logger.log(
          `bootstrap seed: ${inserted.length} new ${category.slug} task(s) ` +
            `inserted silently (no Slack new-task notification)`,
        );
      }

      // Cost guard: auto-generation hits OpenAI for every new task and is
      // by far the most expensive thing this service does. Off by default;
      // set AUTO_GENERATE_PROPOSALS=true in .env to opt back in. When off,
      // the dashboard's per-task "Generate bid" button still calls the
      // generator on demand, so the auto-bid list grows only as the user
      // clicks tasks they care about.
      //
      // BOOTSTRAP RULE: during the silent seed pass we skip this dispatch
      // entirely. Seeded tasks are display-only — they will never be
      // auto-bid on. The operator can still manually fire "Generate bid"
      // from the dashboard for a specific seeded task. Auto-bidding only
      // happens for tasks discovered by a per-minute cron tick AFTER
      // bootstrap completes, i.e. genuinely-new posts.
      const autoGen = this.config.get<string>('AUTO_GENERATE_PROPOSALS') === 'true';
      if (autoGen && inserted.length > 0 && !opts.silentNewTaskSlack) {
        void this.draftProposalsAsync(inserted as TaskRow[])
          .catch((err) => this.logger.warn(`draft proposals failed: ${(err as Error).message}`));
      } else if (inserted.length > 0 && !opts.silentNewTaskSlack) {
        this.logger.log(
          `AUTO_GENERATE_PROPOSALS off — ${inserted.length} new task(s) await manual "Generate bid"`,
        );
      }

      const result: LastRun = {
        at: startedAt.toISOString(),
        category: category.slug,
        inserted: inserted.length,
        total,
        pruned,
      };
      this.lastRuns[category.slug] = result;
      await this.supabase.log('info', 'scraper', `scrape ${category.slug} ok`, result);
      return result;
    } catch (err) {
      const message = (err as Error).message;
      const result: LastRun = {
        at: startedAt.toISOString(),
        category: category.slug,
        inserted: 0,
        total: 0,
        error: message,
      };
      this.lastRuns[category.slug] = result;
      await this.supabase.log('error', 'scraper', `scrape ${category.slug} failed: ${message}`);
      throw err;
    } finally {
      this.inFlight.delete(slug);
    }
  }

  /**
   * CrowdWorks renders the listing client-side; axios+cheerio of the initial
   * HTML returns zero job anchors. We launch a headless Chromium, wait for
   * the job list to mount, then parse the rendered DOM with cheerio.
   * The browser is kept alive between runs to amortise startup cost.
   */
  private async draftProposalsAsync(tasks: TaskRow[]): Promise<void> {
    // CRITICAL COST GUARD: pruneCategory(10) deletes everything but the
    // top-10 tasks per category, so a task that drops off and reappears in
    // a later scrape would re-trigger an LLM call. The seen_tasks tombstone
    // (keyed on external_id, survives prunes and restarts) ensures we only
    // ever pay for a given CrowdWorks listing ONCE. Without this guard, the
    // ~5-cat × 1 Hz scrape cron generates dozens of duplicate LLM calls per
    // hour — last incident: 8,000 calls / $42 in a few days.
    const externalIds = tasks
      .map((t) => t.external_id)
      .filter((id): id is string => !!id);

    let alreadySeen = new Set<string>();
    if (externalIds.length > 0) {
      const { data, error } = await this.supabase.client
        .from('seen_tasks')
        .select('external_id')
        .in('external_id', externalIds);
      if (error) {
        // FAIL-SAFE: if we can't read seen_tasks we cannot tell which jobs
        // we've already paid for. The cost-safe answer is to do NOTHING
        // until the operator fixes the table. Logging loudly so the issue
        // surfaces in the backend log instead of being one line of noise.
        this.logger.error(
          `seen_tasks lookup failed (${error.message}). REFUSING to call OpenAI ` +
            `for ${externalIds.length} task(s) until the seen_tasks table is fixed. ` +
            `Run supabase/schema.sql to create it.`,
        );
        return;
      }
      alreadySeen = new Set((data ?? []).map((r: any) => r.external_id));
    }

    const fresh = tasks.filter((t) => !alreadySeen.has(t.external_id ?? ''));
    const skipped = tasks.length - fresh.length;
    if (skipped > 0) {
      this.logger.log(
        `seen_tasks: skipping ${skipped} re-discovered task(s); generating for ${fresh.length}`,
      );
    }
    if (fresh.length === 0) return;

    // Mark every external_id as seen BEFORE the LLM call — even if the LLM
    // call fails, we don't want to retry it on the next scrape cycle and
    // burn another token. The operator can manually delete a row from
    // seen_tasks if they want to re-attempt a specific job.
    const inserts = fresh.map((t) => ({
      external_id: t.external_id,
      outcome: 'generating',
    }));
    const { error: insertErr } = await this.supabase.client
      .from('seen_tasks')
      .upsert(inserts, { onConflict: 'external_id', ignoreDuplicates: true });
    if (insertErr) {
      // Same FAIL-SAFE policy: if we can't insert, we can't guarantee
      // we won't re-bill on the next cycle. Refuse.
      this.logger.error(
        `seen_tasks insert failed (${insertErr.message}). REFUSING to call ` +
          `OpenAI to avoid duplicate billing on the next scrape.`,
      );
      return;
    }

    this.logger.log(`auto-generating proposals for ${fresh.length} new task(s)`);
    await Promise.allSettled(
      fresh.map(async (t) => {
        try {
          await this.generator.generateForTask(t);
        } catch (err) {
          const msg = (err as Error).message ?? '';
          if (/foreign key|proposals_task_id_fkey/i.test(msg)) return; // pruned race
          this.logger.warn(
            `background proposal generation failed for ${t.id ?? '?'}: ${msg}`,
          );
        }
      }),
    );
  }

  private async fetchPage(url: string, category: CategoryDef): Promise<UpsertTaskInput[]> {
    this.logger.log(`GET ${url}`);
    const html = await this.browserSvc.fetchHtml(url, {
      waitFor: 'a[href*="/public/jobs/"]',
      timeoutMs: 30_000,
    });
    return this.parseHtml(html, category);
  }

  private parseHtml(html: string, category: CategoryDef): UpsertTaskInput[] {
    const $ = cheerio.load(html);
    const rows = new Map<string, UpsertTaskInput>();

    $('li').each((_, el) => {
      const li = $(el);
      const titleLink = li.find('a[href*="/public/jobs/"]').first();
      const href = titleLink.attr('href');
      if (!href) return;
      const m = href.match(/\/public\/jobs\/(\d+)/);
      if (!m) return;
      const externalId = m[1];
      if (rows.has(externalId)) return;

      const absoluteUrl = href.startsWith('http') ? href : `https://crowdworks.jp${href}`;
      const title = titleLink.text().trim() || `CrowdWorks job ${externalId}`;

      const description = li
        .find('[class*="_jobDescription"]')
        .first()
        .text()
        .trim()
        .slice(0, 4000);

      const paymentLabel = li.find('[class*="_paymentLabel"]').first().text().trim();
      const paymentType =
        /時間/.test(paymentLabel) ? 'hourly'
        : /固定/.test(paymentLabel) ? 'fixed_price'
        : undefined;

      const amountText = li
        .find('[class*="_amountValue"]')
        .first()
        .text()
        .replace(/[, ]/g, '')
        .trim();
      const price = amountText ? Number(amountText) : undefined;
      const budgetText =
        `${paymentLabel} ${amountText ? amountText + '円' : ''}`.trim() || undefined;

      // "_applicationNumber" may contain "応募数N 人" — extract the digit run.
      const applicationsRaw = li
        .find('[class*="_applicationNumber"]')
        .first()
        .text()
        .trim();
      const applicationDigits = applicationsRaw.match(/\d+/);
      const applicationCount = applicationDigits ? Number(applicationDigits[0]) : undefined;

      const contractStatus = li
        .find('[class*="_contractStatusCell"] span')
        .last()
        .text()
        .trim() || undefined;

      const deadlineDaysText = li.find('[class*="_daysNumPc"]').first().text().trim();
      const deadlineDays = deadlineDaysText
        ? Number(deadlineDaysText.replace(/[^\d]/g, ''))
        : undefined;
      const deadlineText = li.find('[class*="_absoluteDate"]').first().text().trim() || undefined;

      const clientNameNode = li.find('[class*="_userNameLink"]').first();
      const clientName = clientNameNode.text().trim() || undefined;
      const clientHref = clientNameNode.attr('href');
      const clientUrl = clientHref
        ? (clientHref.startsWith('http') ? clientHref : `https://crowdworks.jp${clientHref}`)
        : undefined;
      // CrowdWorks lazy-loads avatars: the visible <img> typically has a
      // gray-silhouette `data:image/svg+xml,…` placeholder in `src` and the
      // real CDN URL in `data-src` / `srcset`. Pick the most "real" one we
      // can. Protocol-relative URLs (`//cw-img.s3…`) are upgraded to https,
      // and `data:` placeholders are dropped so the frontend renders the
      // initials fallback (and Slack image blocks don't break).
      const imgEl = li.find('[class*="_clientImage"]').first();
      const candidates = [
        imgEl.attr('data-src'),
        imgEl.attr('data-original'),
        imgEl.attr('data-lazy'),
        imgEl.attr('srcset')?.split(',')[0]?.trim().split(/\s+/)[0],
        imgEl.attr('src'),
      ].filter((s): s is string => !!s);
      const realUrl = candidates.find((s) => !s.startsWith('data:'));
      const clientAvatarUrl = realUrl
        ? realUrl.startsWith('//')
          ? `https:${realUrl}`
          : realUrl.startsWith('/')
            ? `https://crowdworks.jp${realUrl}`
            : realUrl
        : undefined;

      const postedTime = li.find('time[datetime]').first().attr('datetime');
      const postedAt = postedTime ? new Date(postedTime).toISOString() : new Date().toISOString();

      const isNew =
        li.find('[class*="_status_new"]').length > 0 ||
        /新着/.test(li.find('[class*="_ribbon"]').text());

      rows.set(externalId, {
        external_id: externalId,
        url: absoluteUrl,
        title,
        description: description || undefined,
        category_id: category.categoryId,
        category_slug: category.slug,
        payment_type: paymentType,
        budget_text: budgetText,
        price,
        client_name: clientName,
        client_url: clientUrl,
        client_avatar_url: clientAvatarUrl,
        application_count: applicationCount,
        contract_status: contractStatus,
        deadline_days: deadlineDays,
        deadline_text: deadlineText,
        is_new: isNew,
        posted_at: postedAt,
      });
    });

    const out = [...rows.values()];
    this.logger.log(`parsed ${out.length} tasks from ${category.slug}`);
    return out;
  }
}
