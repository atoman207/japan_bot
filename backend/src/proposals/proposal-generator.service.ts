import { forwardRef, Inject, Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import OpenAI from 'openai';

import { SettingsService } from '../settings/settings.service';
import { TasksService, TaskRow } from '../tasks/tasks.service';
import { TaskDetailsService } from '../tasks/task-details.service';
import { ProposalsService } from './proposals.service';
import { ProposalSubmitterService } from './proposal-submitter.service';
import { SupabaseService } from '../supabase/supabase.service';

@Injectable()
export class ProposalGeneratorService implements OnModuleInit {
  private readonly logger = new Logger(ProposalGeneratorService.name);
  private readonly openai: OpenAI | null;
  private readonly model: string;
  private readonly tokenConfigured: boolean;
  private promptTemplate: string = '';
  /**
   * Per-process LLM-failure counter, keyed on external_id. Used to bound
   * retry attempts so a persistently-failing task doesn't spam Slack
   * forever. Resets on backend restart (intentional — a new process
   * deserves a fresh try at any transient OpenAI / network hiccup).
   */
  private readonly llmFailureCounts = new Map<string, number>();

  constructor(
    private readonly config: ConfigService,
    private readonly settingsSvc: SettingsService,
    private readonly tasksSvc: TasksService,
    private readonly taskDetailsSvc: TaskDetailsService,
    private readonly proposalsSvc: ProposalsService,
    private readonly supabase: SupabaseService,
    @Inject(forwardRef(() => ProposalSubmitterService))
    private readonly submitter: ProposalSubmitterService,
  ) {
    const key = this.config.get<string>('OPENAI_API_KEY');
    // gpt-4o-mini is the right cost/quality point for Japanese long-form
    // bid prose: ~$0.15 input / $0.60 output per 1M tokens (vs gpt-5-mini's
    // $0.25 / $2.00 — ~3× cheaper on output, and no reasoning-token
    // surprise). Quality is sufficient — this is the model the system used
    // before we briefly experimented with gpt-5-mini.
    this.model = this.config.get<string>('OPENAI_MODEL') ?? 'gpt-4o-mini';
    this.tokenConfigured = !!(key && key.trim().length > 0);
    // 90s per call + 3 retries. The system prompt has grown to ~18 KB
    // (~6,000 tokens) and the output target is 1,200–2,000 chars, so a
    // full call can legitimately take 30-60s on gpt-4o-mini during
    // OpenAI's busy hours. The previous 30s ceiling was killing real
    // requests mid-stream and stranding tasks at seen_tasks.outcome=
    // 'generating' with no proposal row to retry. 90s with retries gives
    // OpenAI room to finish while still bounding the worst case.
    this.openai = key
      ? new OpenAI({ apiKey: key, timeout: 90_000, maxRetries: 3 })
      : null;
    if (!this.openai) {
      this.logger.warn('OPENAI_API_KEY missing — using template fallback for proposals.');
    } else {
      this.logger.log(`OpenAI client armed (model=${this.model})`);
    }
  }

  /** True if this.model is a gpt-5 family member (different request schema). */
  private get isGpt5Family(): boolean {
    return /^gpt-5/i.test(this.model);
  }

  /** Whether the OpenAI API key/token is configured for this process. */
  isTokenConfigured(): boolean {
    return this.tokenConfigured;
  }

  /**
   * Load the long Japanese bid-prompt at startup. The author edits this
   * file (profile + portfolio + style + instructions) and the model uses
   * it verbatim as the system / instruction prompt for every generation.
   */
  async onModuleInit() {
    const explicit = this.config.get<string>('PROPOSAL_PROMPT_PATH');
    const candidates = [
      explicit ? path.resolve(process.cwd(), explicit) : null,
      path.resolve(process.cwd(), 'prompts/auto-bid.md'),
      path.resolve(process.cwd(), '../frontend/prompt.md'),
    ].filter((p): p is string => !!p);

    for (const p of candidates) {
      try {
        this.promptTemplate = await fs.readFile(p, 'utf8');
        this.logger.log(`loaded proposal prompt from ${p} (${this.promptTemplate.length} chars)`);
        return;
      } catch { /* try next */ }
    }
    this.logger.warn(`no proposal prompt found in any of: ${candidates.join(', ')}`);
  }

  /**
   * Draft a proposal for one task.
   * - Skip-if-exists by default → zero OpenAI calls when a draft is already
   *   in the DB. This makes the endpoint safe to call repeatedly.
   * - `opts.force=true` deletes the existing draft and produces a fresh one,
   *   used by the "Regenerate" button.
   * - Filter rules from settings still apply, so we don't waste tokens on
   *   obviously-irrelevant jobs.
   */
  async generateForTask(task: TaskRow, opts: { force?: boolean } = {}): Promise<void> {
    const settings = await this.settingsSvc.get();

    // Defense-in-depth: even if the scraper's seen_tasks check passes us
    // through, double-check the tombstone here. Catches manual UI
    // "Generate bid" clicks on a job we've already paid OpenAI for.
    // opts.force lets the operator override (e.g. they explicitly want a
    // fresh draft because the previous one was bad).
    //
    // IMPORTANT: only TERMINAL outcomes ('generated', 'sent') count as
    // "already processed." The scraper inserts `outcome='generating'`
    // immediately before calling this method as a cost guard against a
    // concurrent cron tick — treating that as "skip" would refuse the
    // very call the scraper just dispatched, leaving the bid unprocessed.
    // 'seed_skipped' (the bootstrap-pass marker for display-only rows)
    // is also a skip signal so seeded tasks aren't auto-bid on.
    if (!opts.force && task.external_id) {
      const { data: seen, error: seenErr } = await this.supabase.client
        .from('seen_tasks')
        .select('outcome, proposal_id')
        .eq('external_id', task.external_id)
        .maybeSingle();
      if (seenErr) {
        // FAIL-SAFE: cannot verify → refuse the LLM call.
        this.logger.error(
          `seen_tasks check failed for ${task.external_id} (${seenErr.message}). ` +
            `REFUSING to call OpenAI to avoid duplicate billing.`,
        );
        return;
      }
      const terminalOutcomes = new Set(['generated', 'sent', 'seed_skipped']);
      if (seen && terminalOutcomes.has(seen.outcome ?? '')) {
        this.logger.log(
          `seen_tasks: external_id=${task.external_id} already processed ` +
            `(outcome=${seen.outcome}, proposal=${seen.proposal_id ?? '—'}) ` +
            `— skipping LLM call. Pass force=true to override.`,
        );
        return;
      }
      // outcome === 'generating' means a concurrent in-flight run (us, or
      // another worker). Falling through is correct: the alreadySent and
      // existing-draft guards below catch the actual race conditions.
    }

    // Cost guard: hard daily cap on LLM calls. Counts the last 24 h of
    // proposals in the DB (LLM-generated only). When the cap trips, we
    // skip the LLM call entirely for the rest of the rolling window so a
    // runaway loop can't burn through OpenAI credit again. opts.force
    // (manual UI Regenerate) bypasses the cap so the operator can always
    // get a draft on demand.
    if (!opts.force) {
      const maxPerDay = Number(this.config.get('MAX_LLM_CALLS_PER_DAY') ?? 100);
      const since = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
      const { count, error: countErr } = await this.supabase.client
        .from('proposals')
        .select('id', { count: 'exact', head: true })
        .gte('created_at', since);
      if (countErr) {
        this.logger.warn(`daily-cap query failed: ${countErr.message}`);
      } else if ((count ?? 0) >= maxPerDay) {
        this.logger.warn(
          `daily LLM cap reached (${count}/${maxPerDay}) — skipping ${task.id}. ` +
            `Adjust MAX_LLM_CALLS_PER_DAY in .env if you want a higher ceiling.`,
        );
        return;
      }
    }

    if (!this.passesFilters(task, settings.keywords_include, settings.keywords_exclude)) {
      await this.tasksSvc['supabase'].client
        .from('tasks')
        .update({ status: 'skipped' })
        .eq('id', task.id);
      return;
    }

    // Hard guard: if any proposal for this task has already been submitted,
    // do not generate a new one. Survives restarts (queries Supabase).
    const { data: alreadySent, error: sentErr } = await this.supabase.client
      .from('proposals')
      .select('id, status')
      .eq('task_id', task.id)
      .in('status', ['sent', 'approved'])
      .limit(1);
    if (sentErr) {
      this.logger.warn(`duplicate-bid check failed for ${task.id}: ${sentErr.message}`);
    } else if (alreadySent && alreadySent.length > 0) {
      this.logger.log(
        `task ${task.id} already bid on (proposal ${alreadySent[0].id}) — skipping generation`,
      );
      return;
    }

    const existing = await this.proposalsSvc.list({ taskId: task.id, limit: 1 });
    if (existing.total > 0 && !opts.force) {
      this.logger.log(`proposal already exists for ${task.id} — skipping LLM call`);
      return;
    }
    if (existing.total > 0 && opts.force) {
      // Drop the stale draft so the unique (task_id, …) constraints don't
      // collide and so the UI sees the new content as "the" proposal.
      try {
        await this.proposalsSvc.deleteById(existing.data[0].id);
      } catch (err) {
        this.logger.warn(`force regen: could not delete old proposal: ${(err as Error).message}`);
      }
    }

    // For accuracy: the listing card only ships ~100-200 chars of description.
    // Pull the full job-detail page before calling the LLM so the proposal
    // reflects the actual requirements instead of a snippet. Cached on the
    // task row, so a later dashboard click is instant. Best-effort — if the
    // detail fetch fails (CW timeout, layout change), fall back to whatever
    // description we have rather than aborting the generation.
    //
    // We ALSO pull the budget cell from the detail page here. The listing
    // page only returns a single number (often the lowball end of a range),
    // so a "100,000-500,000円" job would otherwise bid at 100k. The detail
    // page extractor returns the highest yen amount in the budget cell.
    let taskForLlm: TaskRow = task;
    let detailMaxPrice: number | null = null;
    let detailBudgetText: string | null = null;
    if (this.openai) {
      try {
        const details = await this.taskDetailsSvc.get(task.id);
        const full = details.description_full ?? details.description ?? null;
        const snippetLen = (task.description ?? '').length;
        if (full && full.length > snippetLen) {
          taskForLlm = { ...task, description: full };
          this.logger.log(
            `fetched full detail for ${task.id} (${snippetLen} → ${full.length} chars)`,
          );
        }
        detailMaxPrice = details.detail_max_price ?? null;
        detailBudgetText = details.detail_budget_text ?? null;
      } catch (err) {
        this.logger.warn(
          `detail prefetch failed for ${task.id}, falling back to listing snippet: ${(err as Error).message}`,
        );
      }
    }

    // Choose the bid amount:
    //   1. Highest yen from the detail-page budget cell (preferred — handles
    //      "100,000-500,000円" ranges correctly).
    //   2. The listing-page single price (for fixed-price listings).
    //   3. Per-category market-rate fallback when neither is available:
    //        - system category → ¥600,000 (mid of ¥100k-¥1M)
    //        - other categories → ¥250,000 (mid of ¥50k-¥500k)
    const slug = task.category_slug ?? 'system';
    const fallback = slug === 'system' ? 600_000 : 250_000;
    const chosenBid =
      (detailMaxPrice && detailMaxPrice > 0 && detailMaxPrice) ||
      (task.price && task.price > 0 && task.price) ||
      fallback;
    this.logger.log(
      `bid amount for ${task.id}: ¥${chosenBid.toLocaleString('ja-JP')} ` +
        `(detailMax=${detailMaxPrice ?? 'n/a'}, listingPrice=${task.price ?? 'n/a'}, ` +
        `fallback=${fallback}, category=${slug})`,
    );

    // Surface the budget context to the LLM so its milestone math uses the
    // right number. We attach it to the user-message via buildTaskBlock.
    taskForLlm = {
      ...taskForLlm,
      price: chosenBid,
      budget_text: detailBudgetText ?? taskForLlm.budget_text,
    };

    // STRICT POLICY: only persist a proposal when the LLM actually produced
    // a body. If the LLM call fails (timeout, empty content, API error) we
    // log it, mark the task back to 'matched' for retry on the next cycle,
    // and return WITHOUT writing anything to the proposals table. This is
    // what prevents the "template (llm_failed: ...)" rows from appearing on
    // the dashboard or being submitted to CrowdWorks.
    if (!this.openai) {
      this.logger.warn(`no OpenAI client — skipping proposal for ${task.id}`);
      return;
    }

    const llm = await this.generateWithLLM(taskForLlm);
    if (llm.ok !== true) {
      const reason = (llm as { ok: false; reason: string }).reason;
      this.logger.warn(
        `LLM generation failed for ${task.id} (${reason}) — NOT writing a proposal row`,
      );
      await this.supabase.log('warn', 'proposer', `llm failed ${task.id}`, {
        reason,
        title: task.title,
      });

      // Reset task status so the next scrape tick or a manual click can retry.
      await this.supabase.client
        .from('tasks')
        .update({ status: 'pending' })
        .eq('id', task.id);

      // CRITICAL: leaving seen_tasks.outcome='generating' on this
      // external_id strands the task forever — the scraper's
      // set-membership newness check excludes anything in seen_tasks
      // regardless of outcome, so the next cron tick wouldn't re-discover
      // it. We use an in-process retry counter to bound recovery:
      //   - attempts 1..MAX_LLM_RETRIES: delete the seen_tasks row so
      //     the next cron tick re-fires (yes, this re-sends a Slack
      //     new-task notification — that's the cost of recovery)
      //   - attempts > MAX_LLM_RETRIES: mark outcome='failed' so we
      //     stop trying and don't spam Slack indefinitely
      // The counter resets on backend restart, which is fine — a fresh
      // process deserves another shot at a transient OpenAI hiccup.
      if (task.external_id) {
        const prior = this.llmFailureCounts.get(task.external_id) ?? 0;
        const next = prior + 1;
        this.llmFailureCounts.set(task.external_id, next);
        const MAX_LLM_RETRIES = 3;
        if (next >= MAX_LLM_RETRIES) {
          await this.supabase.client
            .from('seen_tasks')
            .upsert(
              { external_id: task.external_id, outcome: 'failed' },
              { onConflict: 'external_id' },
            );
          this.logger.warn(
            `seen_tasks: external_id=${task.external_id} marked 'failed' ` +
              `after ${next} LLM attempts this process — will not retry`,
          );
        } else {
          await this.supabase.client
            .from('seen_tasks')
            .delete()
            .eq('external_id', task.external_id);
          this.logger.log(
            `seen_tasks: cleared ${task.external_id} for retry ` +
              `(attempt ${next}/${MAX_LLM_RETRIES} this process)`,
          );
        }
      }
      return;
    }

    // LLM call succeeded — clear any retry counter for this external_id.
    if (task.external_id) {
      this.llmFailureCounts.delete(task.external_id);
    }

    const content = llm.text;
    const modelTag = this.model;

    const created = await this.proposalsSvc.create({
      task_id: task.id,
      content,
      status: 'draft',
      model: modelTag,
      bid_amount: String(chosenBid),
      metadata: {
        llm_generated: true,
        external_id: task.external_id,
        detail_max_price: detailMaxPrice,
        detail_budget_text: detailBudgetText,
        listing_price: task.price ?? null,
        category_fallback_used: !detailMaxPrice && !task.price ? fallback : null,
      },
    });

    // Record the LLM spend in seen_tasks so any future scrape or manual
    // generate for the same external_id short-circuits. The scraper
    // pre-inserts these as 'generating'; we flip to 'generated' here so
    // the audit trail reads cleanly.
    if (task.external_id) {
      await this.supabase.client
        .from('seen_tasks')
        .upsert(
          {
            external_id: task.external_id,
            outcome: 'generated',
            proposal_id: created.id,
          },
          { onConflict: 'external_id' },
        )
        .then(({ error }) => {
          if (error) this.logger.warn(`seen_tasks update failed: ${error.message}`);
        });
    }

    // Hard cap: 20 proposals max. Deletes the oldest beyond that on every
    // insert so the auto-bid list never grows unbounded. Best-effort —
    // failures here don't block the proposal flow.
    try { await this.proposalsSvc.pruneToCount(20); } catch (err) {
      this.logger.warn(`proposals prune failed: ${(err as Error).message}`);
    }

    await this.supabase.client.from('tasks').update({ status: 'matched' }).eq('id', task.id);
    await this.supabase.log('info', 'proposer', `proposal drafted for task ${task.id}`, {
      title: task.title,
      length: content.length,
    });

    // As soon as an LLM-generated draft lands, push it to CrowdWorks. The
    // user's product rule is "bid created => bid sent" — there is no
    // separate approval queue. settings.auto_send_enabled is no longer
    // gating this; if the operator wants to pause submissions, they can
    // unset OPENAI_API_KEY or CROWDWORKS_EMAIL/PASSWORD which the layers
    // below will detect and refuse.
    this.logger.log(
      `auto-submit: dispatching ${created.id} for task ${task.id} immediately after generation`,
    );
    void this.submitter
      .submit(created.id)
      .then((r) =>
        this.logger.log(
          `auto-submit ${created.id}: ${r.ok ? 'OK' : 'FAIL — ' + r.message}`,
        ),
      )
      .catch((err) =>
        this.logger.warn(
          `auto-submit ${created.id} threw: ${(err as Error).message}`,
        ),
      );
  }

  /**
   * Force a fresh LLM generation for a task. Throws when the LLM fails so the
   * caller surfaces the error instead of receiving the (now-deleted) template.
   */
  async regenerateForTask(taskId: string): Promise<string> {
    const task = await this.tasksSvc.findById(taskId);
    if (!this.openai) {
      throw new Error('OPENAI_API_KEY is not configured — cannot regenerate.');
    }
    const llm = await this.generateWithLLM(task);
    if (llm.ok !== true) {
      const reason = (llm as { ok: false; reason: string }).reason;
      throw new Error(`LLM generation failed: ${reason}`);
    }
    return llm.text;
  }

  private passesFilters(task: TaskRow, include: string[], exclude: string[]): boolean {
    const haystack = `${task.title} ${task.description ?? ''}`.toLowerCase();
    if (exclude?.some((k) => k && haystack.includes(k.toLowerCase()))) return false;
    if (include?.length && !include.some((k) => k && haystack.includes(k.toLowerCase()))) return false;
    return true;
  }

  private buildTaskBlock(task: TaskRow): string {
    const hasClientBudget =
      !!task.budget_text &&
      !/未指定|相談|要相談|未設定/.test(task.budget_text);
    const budgetLabel = hasClientBudget
      ? `予算 : ${task.budget_text} (採用上限 ${task.price?.toLocaleString('ja-JP') ?? '?'}円 — マイルストーンはこの金額の合計に必ず一致させること)`
      : `予算 : クライアント未提示 — マイルストーン合計は ${task.price?.toLocaleString('ja-JP') ?? '?'}円 を採用市場相場として提示し「ご相談の上、調整可能」と一言添えること`;
    return [
      '====================',
      '【今回応募する案件情報】',
      `タイトル : ${task.title}`,
      `カテゴリ : ${task.category_slug ?? 'system'}`,
      `説明 : ${task.description ?? '(記載なし)'}`,
      budgetLabel,
      `掲載クライアント : ${task.client_name ?? '貴社'}`,
      `応募状況 : ${task.application_count != null ? `${task.application_count}人応募 / 契約 ${task.contract_status ?? '-'}` : '-'}`,
      `納期 : ${task.deadline_text ?? (task.deadline_days != null ? `あと${task.deadline_days}日` : '不明')}`,
      `案件URL : ${task.url}`,
      '====================',
      '上記の指示に従って、ネイティブな日本語で完全な提案文を作成してください。',
      '挨拶や前置きを除いた提案本文だけを返してください。',
      'マイルストーンは固定日付ではなく「契約締結後◯日以内」のような相対日数（各5〜10日）で示すこと。',
    ].join('\n');
  }

  /**
   * Returns the LLM-generated proposal text plus an ok/reason flag so the
   * caller can decide whether to use the text or fall back. We never return
   * the boilerplate template from this method — that's the caller's job —
   * so the caller can audit whether a "draft" is real or recycled boilerplate.
   */
  private async generateWithLLM(
    task: TaskRow,
  ): Promise<{ ok: true; text: string } | { ok: false; reason: string }> {
    if (!this.openai) return { ok: false, reason: 'no_openai_client' };
    try {
      // Stable across every call — goes in the SYSTEM message so OpenAI's
      // automatic prefix caching kicks in (kicks in around 1024 input tokens
      // and ours is ~3k). After the first call, this prefix is cached and
      // billed/processed cheaper + faster for subsequent calls.
      const systemContent =
        'あなたは経験豊富なフルスタック・AIエンジニアであり、CrowdWorksの案件に対する応募提案文（日本語）を執筆します。\n' +
        '出力は提案文本文のみ。前置き・後置き・コードブロック禁止。敬体（ですます調）。\n\n' +
        (this.promptTemplate ? this.promptTemplate.trim() : '');

      // The prompt asks for a 1,200–2,000 character Japanese proposal with
      // structured milestones, 5 portfolio items, and 2+ tailored
      // questions. At ~1 token/char for Japanese, that's ~1,200–2,000
      // visible tokens. We give the non-reasoning models 2,500 (room for
      // structure + a small safety margin) and gpt-5-family models 7,000
      // (≈ 2,000 visible + ≈ 5,000 reasoning headroom, since reasoning
      // tokens are subtracted from the same budget).
      const messages = [
        { role: 'system' as const, content: systemContent },
        { role: 'user' as const, content: this.buildTaskBlock(task) },
      ];
      const params: Record<string, unknown> = this.isGpt5Family
        ? {
            model: this.model,
            messages,
            max_completion_tokens: 7000,
            reasoning_effort: 'low',
          }
        : {
            model: this.model,
            messages,
            temperature: 0.6,
            top_p: 0.9,
            max_tokens: 2500,
          };

      const completion = await this.openai.chat.completions.create(params as any);
      const rawText = completion.choices[0]?.message?.content?.trim();
      if (!rawText) {
        const finishReason = completion.choices[0]?.finish_reason ?? 'unknown';
        this.logger.warn(
          `OpenAI returned empty content for ${task.id} (finish_reason=${finishReason})`,
        );
        return { ok: false, reason: `empty_content_${finishReason}` };
      }
      // Useful for catching cache hits in the logs: cached_tokens shows the
      // portion of input tokens served from cache.
      const cached = (completion as any).usage?.prompt_tokens_details?.cached_tokens;
      if (cached) this.logger.log(`OpenAI prompt cache hit: ${cached} tokens`);
      // Defensive sanitiser: the prompt forbids asterisks / Markdown but
      // some models still echo **bold** or - bullets. Strip them so the
      // CrowdWorks message field doesn't show raw Markdown.
      const text = sanitiseProposalText(rawText);
      return { ok: true, text };
    } catch (err) {
      const msg = (err as Error).message;
      this.logger.error(`OpenAI generation failed for ${task.id}: ${msg}`);
      return { ok: false, reason: msg.slice(0, 200) };
    }
  }
}

/**
 * Strip Markdown / asterisks the LLM occasionally echoes despite the
 * prompt forbidding them. The CrowdWorks bid field is a plain textarea —
 * raw "**bold**" or "- bullet" lines look unprofessional. This sanitiser
 * is intentionally conservative: it only touches inline emphasis,
 * leading bullets, and bare asterisks; it does NOT collapse line breaks
 * or rewrite the proposal body.
 */
function sanitiseProposalText(input: string): string {
  let s = input;
  // Markdown bold/italic: **x**, __x__, *x*, _x_ → x
  s = s.replace(/\*\*([^*]+)\*\*/g, '$1');
  s = s.replace(/__([^_]+)__/g, '$1');
  s = s.replace(/\*([^*\n]+)\*/g, '$1');
  // Remove any stray asterisks left over (half- and full-width).
  s = s.replace(/[*\u{FF0A}]/gu, '');
  // Convert leading "- " bullets to Japanese "・" bullets.
  s = s.replace(/^[ \t]*-[ \t]+/gm, '・');
  // Strip leading ATX-style Markdown headings: "# " / "## " etc.
  s = s.replace(/^#{1,6}[ \t]+/gm, '');
  // Strip leading "> " blockquote markers.
  s = s.replace(/^[ \t]*>[ \t]?/gm, '');
  // Strip inline backticks but keep the inner text.
  s = s.replace(/`([^`]+)`/g, '$1');
  return s.trim();
}

