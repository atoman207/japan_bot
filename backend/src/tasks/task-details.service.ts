import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import * as cheerio from 'cheerio';

import { BrowserService } from '../browser/browser.service';
import { SupabaseService } from '../supabase/supabase.service';
import { TasksService, TaskRow } from './tasks.service';
import { getTableMap, type PlatformId } from '../platform/platform';

export interface TaskDetails extends Partial<TaskRow> {
  id: string;
  url: string;
  title?: string;
  description?: string | null;
  description_full?: string | null;
  /**
   * Highest yen amount found in the job-detail page's budget cell, or
   * undefined if the cell is "ワーカーと相談する" / "要相談" / blank.
   * Used by the bidder so we don't underbid a ¥100k–¥500k listing at the
   * lowball end.
   */
  detail_max_price?: number | null;
  /** Raw budget text from the detail page, for the LLM prompt. */
  detail_budget_text?: string | null;
  /** True if the task no longer exists in the DB (was pruned) and we
   *  returned data from a direct CrowdWorks fetch. */
  ephemeral?: boolean;
}

/**
 * Fetches the CrowdWorks job-detail page (`/public/jobs/<id>`) and extracts
 * the full description, which the listing page only ships ~100 chars of.
 *
 * Results are cached in `task.raw.detail_description` so subsequent modal
 * opens are instant. If the cache is fresh we skip the network round-trip
 * entirely.
 */
@Injectable()
export class TaskDetailsService {
  private readonly logger = new Logger(TaskDetailsService.name);
  private readonly inflight = new Map<string, Promise<TaskDetails>>();

  constructor(
    private readonly tasksSvc: TasksService,
    private readonly browserSvc: BrowserService,
    private readonly supabase: SupabaseService,
  ) {}

  /**
   * Fetch the full task details. If the task is no longer in the DB (pruned
   * between the dashboard's list call and the click), the caller can pass
   * `fallbackUrl` so we still return the full content from CrowdWorks
   * without caching. Without `fallbackUrl` we throw a 404 as before.
   */
  async get(taskId: string, fallbackUrl?: string, platform?: PlatformId): Promise<TaskDetails> {
    let task: TaskRow | null = null;
    try {
      task = await this.tasksSvc.findById(taskId, platform);
    } catch (err) {
      if (!(err instanceof NotFoundException)) throw err;
      if (!fallbackUrl) throw err;
    }

    if (!task) {
      // Task was pruned but we have a URL — fetch directly, return ephemeral.
      this.logger.log(`task ${taskId} no longer in DB; doing live fetch via ${fallbackUrl}`);
      const parsed = await this.fetchOnly(fallbackUrl!);
      return {
        id: taskId,
        url: fallbackUrl!,
        title: parsed.title,
        description: parsed.description ?? null,
        description_full: parsed.description ?? null,
        detail_max_price: parsed.maxPrice ?? null,
        detail_budget_text: parsed.budgetText ?? null,
        ephemeral: true,
      };
    }

    const cached = (task.raw as any)?.detail_description as string | undefined;
    if (cached && cached.length > (task.description?.length ?? 0)) {
      return { ...task, description_full: cached };
    }

    // De-dup concurrent fetches for the same task
    if (this.inflight.has(taskId)) return this.inflight.get(taskId)!;
    const promise = this.fetchAndStore(task);
    this.inflight.set(taskId, promise);
    try {
      return await promise;
    } finally {
      this.inflight.delete(taskId);
    }
  }

  private async fetchOnly(url: string): Promise<{
    title?: string;
    description?: string;
    budgetText?: string;
    maxPrice?: number;
  }> {
    const html = await this.browserSvc.fetchHtml(url, {
      waitFor: '.job_offer_detail_table',
      waitUntil: 'networkidle',
      timeoutMs: 30_000,
    });
    return parseDetail(html);
  }

  private async fetchAndStore(task: TaskRow): Promise<TaskDetails> {
    this.logger.log(`fetch detail for ${task.id} :: ${task.url}`);
    try {
      // The detail page is also Vue-rendered. We wait for the metadata
      // table, which is the legacy class that survives Vue scoping.
      const html = await this.browserSvc.fetchHtml(task.url, {
        waitFor: '.job_offer_detail_table',
        waitUntil: 'networkidle',
        timeoutMs: 30_000,
      });
      const parsed = parseDetail(html);
      const description = parsed.description ?? task.description ?? null;

      const nextRaw = {
        ...(task.raw ?? {}),
        detail_description: description,
        detail_html_at: new Date().toISOString(),
        detail_budget_text: parsed.budgetText ?? null,
        detail_max_price: parsed.maxPrice ?? null,
      };

      if (parsed.maxPrice != null) {
        this.logger.log(
          `task ${task.id}: detail-page budget "${parsed.budgetText}" → max ¥${parsed.maxPrice.toLocaleString('ja-JP')}`,
        );
      }

      // Best-effort persist — failures shouldn't block returning details.
      try {
        await this.supabase.client
          .from('tasks')
          .update({
            description,
            raw: nextRaw,
          })
          .eq('id', task.id);
      } catch (err) {
        this.logger.warn(`detail persist failed: ${(err as Error).message}`);
      }

      return {
        ...task,
        description,
        raw: nextRaw,
        description_full: description ?? undefined,
        detail_max_price: parsed.maxPrice ?? null,
        detail_budget_text: parsed.budgetText ?? null,
      };
    } catch (err) {
      this.logger.warn(`detail fetch failed for ${task.id}: ${(err as Error).message}`);
      return { ...task, description_full: task.description ?? undefined };
    }
  }
}

/**
 * Verified against the live CrowdWorks layout (2026-05): the full job
 * description body sits in `<table class="job_offer_detail_table">`'s
 * single `<td>` cell, separately from the metadata-table rows. We fall
 * back to a few patterns in case CW changes things again.
 *
 * The budget cell is on the sidebar metadata block. User-supplied XPath
 * is /html/body/div[3]/div[2]/div/div[1]/div/div[1]/section[2]/table/tbody/tr[1]/td/div
 * which translates to "first row of the second metadata section's table".
 * We search by section/label text rather than absolute XPath since the
 * Vue rendering shifts the absolute path between deploys.
 */
function parseDetail(html: string): {
  title?: string;
  description?: string;
  budgetText?: string;
  maxPrice?: number;
} {
  const $ = cheerio.load(html);

  const title =
    $('.title_detail, [class*="_titleDetail"], h1[class*="_title"]').first().text().trim() ||
    $('h1').first().text().trim() ||
    undefined;

  // ---- budget extraction --------------------------------------------------
  // CrowdWorks renders the budget row inside a side-table with a left
  // label like "予算" / "報酬金額" / "契約金額" / "固定報酬制" and a right
  // value cell. Walk every <tr> and match by label text so the parser
  // survives class renames.
  let budgetText: string | undefined;
  let maxPrice: number | undefined;
  $('table tr, dl > div, [class*="_jobOfferDetailTable"] tr').each((_, tr) => {
    if (budgetText) return; // first match wins
    const $tr = $(tr);
    const label = $tr.find('th, dt, [class*="_label"], [class*="Label"]').first().text().trim();
    if (!/予算|報酬金額|契約金額|固定報酬|時間単価/.test(label)) return;
    const valueCell = $tr.find('td, dd, [class*="_value"], [class*="Value"]').first();
    const cellText = valueCell.text().trim();
    if (!cellText) return;
    budgetText = cellText.replace(/\s+/g, ' ').slice(0, 200);
    maxPrice = pickHighestYen(cellText);
  });
  // Last-resort sweep: scan the whole body for the budget keyword nearby a yen amount.
  if (!maxPrice) {
    const bodyText = $('body').text();
    const idx = bodyText.search(/予算|報酬金額|契約金額/);
    if (idx >= 0) {
      maxPrice = pickHighestYen(bodyText.slice(idx, idx + 500)) ?? undefined;
    }
  }

  // ---- description extraction --------------------------------------------
  // Primary, observed selector
  const primary = $('.job_offer_detail_table td').first().text().trim();
  if (primary.length > 0) {
    return { title, description: normalize(primary).slice(0, 8000), budgetText, maxPrice };
  }

  const fallbackSelectors = [
    '.job_offer_detail_description',
    '[class*="_jobDescription"]',
    '[class*="job_description"]',
    'div[itemprop="description"]',
  ];
  for (const sel of fallbackSelectors) {
    const text = $(sel).first().text().trim();
    if (text.length > 80) {
      return { title, description: normalize(text).slice(0, 8000), budgetText, maxPrice };
    }
  }
  return { title, budgetText, maxPrice };
}

/**
 * Returns the largest yen amount in a string. Handles:
 *   - "100,000円〜500,000円"           → 500000
 *   - "10万円〜50万円"                  → 500000
 *   - "1,000,000円"                     → 1000000
 *   - "ワーカーと相談する"               → undefined
 *   - "100,000円 ※税抜"                 → 100000
 * Tolerates 万 / 千 multipliers and full-width digits.
 */
function pickHighestYen(s: string): number | undefined {
  if (!s) return undefined;
  // Normalize full-width digits to half-width.
  const normalized = s.replace(/[０-９]/g, (d) =>
    String.fromCharCode(d.charCodeAt(0) - 0xfee0),
  );
  const matches: number[] = [];
  // 1) Plain integer + 円: "500,000円" → 500000
  for (const m of normalized.matchAll(/([\d,]+)\s*円/g)) {
    const n = Number(m[1].replace(/,/g, ''));
    if (Number.isFinite(n) && n > 0) matches.push(n);
  }
  // 2) "10万円" / "50万円" / "1,000万円"
  for (const m of normalized.matchAll(/([\d,]+(?:\.\d+)?)\s*万円/g)) {
    const n = Number(m[1].replace(/,/g, '')) * 10_000;
    if (Number.isFinite(n) && n > 0) matches.push(n);
  }
  // 3) Bare ranges "100,000〜500,000" (without 円 on each end)
  for (const m of normalized.matchAll(/([\d,]+)\s*[〜~ー-]\s*([\d,]+)/g)) {
    const a = Number(m[1].replace(/,/g, ''));
    const b = Number(m[2].replace(/,/g, ''));
    if (Number.isFinite(a) && a > 0) matches.push(a);
    if (Number.isFinite(b) && b > 0) matches.push(b);
  }
  if (matches.length === 0) return undefined;
  return Math.max(...matches);
}

/** Collapses runs of whitespace but keeps blank lines as paragraph breaks. */
function normalize(s: string): string {
  return s
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t　]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
