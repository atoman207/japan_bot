import { Injectable, Logger, NotFoundException, OnModuleInit } from '@nestjs/common';
import { SupabaseService } from '../supabase/supabase.service';
import { getTableMap, type PlatformId } from '../platform/platform';

export interface ProposalRow {
  id: string;
  task_id: string;
  content: string;
  bid_amount?: string | null;
  delivery_days?: number | null;
  status: string;
  sent_at?: string | null;
  model?: string | null;
  metadata?: Record<string, unknown> | null;
  created_at: string;
  updated_at: string;
}

@Injectable()
export class ProposalsService implements OnModuleInit {
  private readonly logger = new Logger(ProposalsService.name);
  constructor(private readonly supabase: SupabaseService) {}

  /**
   * Boot-time cleanup:
   *   1. Nuke any legacy "template" / "failed_generation" proposal rows
   *      from earlier code paths before we stopped persisting LLM
   *      failures. Without this the UI keeps showing the English
   *      boilerplate forever after a model regression.
   *   2. Reset stranded seen_tasks rows: anything stuck at
   *      outcome='generating' for more than 10 minutes is from a crashed
   *      / timed-out previous attempt. Clearing them lets the next scrape
   *      cycle re-discover those external_ids and try again.
   * Idempotent — safe to run on every start.
   */
  async onModuleInit(): Promise<void> {
    try {
      const { data, error } = await this.supabase.client
        .from('proposals')
        .delete()
        .or(
          [
            "status.eq.failed_generation",
            "status.eq.skipped_duplicate",
            "model.ilike.template%",
            "model.ilike.%llm_failed%",
            "content.ilike.%I would like to apply for this project%",
            "content.ilike.%本案件への応募を希望いたします%",
          ].join(','),
        )
        .select('id');
      if (error) throw error;
      const removed = (data ?? []).length;
      if (removed > 0) {
        this.logger.log(`boot cleanup: removed ${removed} stale template/failed-generation row(s)`);
      }
    } catch (err) {
      this.logger.warn(`boot cleanup failed: ${(err as Error).message}`);
    }

    // Recover stranded seen_tasks rows (outcome='generating' older than
    // 10 minutes — almost certainly from a previous process crash or
    // OpenAI timeout that orphaned the row before it could be updated).
    try {
      const cutoff = new Date(Date.now() - 10 * 60 * 1000).toISOString();
      const { data, error } = await this.supabase.client
        .from('seen_tasks')
        .delete()
        .eq('outcome', 'generating')
        .lt('first_seen', cutoff)
        .select('external_id');
      if (error) throw error;
      const cleared = (data ?? []).length;
      if (cleared > 0) {
        this.logger.log(
          `boot cleanup: cleared ${cleared} stranded seen_tasks ` +
            `row(s) (outcome=generating, age>10min) — these will be ` +
            `re-discovered on the next scrape and retried`,
        );
      }
    } catch (err) {
      this.logger.warn(`stranded seen_tasks cleanup failed: ${(err as Error).message}`);
    }
  }

  async list(params: { status?: string; taskId?: string; limit?: number; offset?: number; platform?: PlatformId }) {
    const limit = Math.min(params.limit ?? 50, 200);
    const offset = params.offset ?? 0;
    const tables = getTableMap(params.platform);

    let query = (this.supabase.client
      .from(tables.proposals) as any)
      .select(`*, task:${tables.tasks}(id, title, url, payment_type, budget_text)`, { count: 'exact' })
      .order('created_at', { ascending: false })
      .range(offset, offset + limit - 1);

    if (params.status) query = query.eq('status', params.status);
    if (params.taskId) query = query.eq('task_id', params.taskId);

    const { data, error, count } = await query;
    if (error) throw error;
    return { data: data ?? [], total: count ?? 0, limit, offset };
  }

  async findById(id: string, platform?: PlatformId): Promise<ProposalRow> {
    const table = getTableMap(platform).proposals;
    const { data, error } = await this.supabase.client
      .from(table)
      .select('*')
      .eq('id', id)
      .maybeSingle();
    if (error) throw error;
    if (!data) throw new NotFoundException(`proposal ${id} not found`);
    return data as ProposalRow;
  }

  async create(row: Partial<ProposalRow> & { task_id: string; content: string }, platform?: PlatformId): Promise<ProposalRow> {
    const table = getTableMap(platform).proposals;
    const { data, error } = await this.supabase.client
      .from(table)
      .insert(row)
      .select('*')
      .single();
    if (error) throw error;
    return data as ProposalRow;
  }

  async deleteById(id: string, platform?: PlatformId): Promise<{ id: string }> {
    const table = getTableMap(platform).proposals;
    const { error } = await this.supabase.client.from(table).delete().eq('id', id);
    if (error) throw error;
    return { id };
  }

  /**
   * Keep at most `keep` proposals (default 20) in the table; delete the
   * oldest beyond that. Called after every new proposal insert so the
   * bid list never grows unbounded. Idempotent: returns 0 when nothing
   * needs trimming.
   */
  async pruneToCount(keep = 20, platform?: PlatformId): Promise<number> {
    const table = getTableMap(platform).proposals;
    const { data, error } = await this.supabase.client
      .from(table)
      .select('id')
      .order('created_at', { ascending: false })
      .range(keep, keep + 999);
    if (error) throw error;
    const ids = (data ?? []).map((r: any) => r.id);
    if (ids.length === 0) return 0;
    const { error: delErr } = await this.supabase.client
      .from(table)
      .delete()
      .in('id', ids);
    if (delErr) throw delErr;
    this.logger.log(`pruned ${ids.length} oldest proposal(s) — cap is ${keep}`);
    return ids.length;
  }

  async update(id: string, patch: Partial<ProposalRow>, platform?: PlatformId): Promise<ProposalRow> {
    const table = getTableMap(platform).proposals;
    const { id: _i, ...rest } = patch;
    const { data, error } = await this.supabase.client
      .from(table)
      .update(rest)
      .eq('id', id)
      .select('*')
      .single();
    if (error) throw error;
    return data as ProposalRow;
  }

  async approve(id: string, platform?: PlatformId): Promise<ProposalRow> {
    return this.update(id, { status: 'approved' }, platform);
  }

  async markSent(id: string, platform?: PlatformId): Promise<ProposalRow> {
    return this.update(id, { status: 'sent', sent_at: new Date().toISOString() }, platform);
  }

  async reject(id: string, platform?: PlatformId): Promise<ProposalRow> {
    return this.update(id, { status: 'rejected' }, platform);
  }
}
