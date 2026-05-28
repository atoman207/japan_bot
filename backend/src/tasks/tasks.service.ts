import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { SupabaseService } from '../supabase/supabase.service';
import { getTableMap, type PlatformId } from '../platform/platform';

export interface TaskRow {
  id: string;
  external_id: string;
  url: string;
  title: string;
  description?: string | null;
  category_id?: number | null;
  category_slug?: string | null;
  payment_type?: string | null;
  budget_text?: string | null;
  price?: number | null;
  client_name?: string | null;
  client_url?: string | null;
  client_avatar_url?: string | null;
  application_count?: number | null;
  contract_status?: string | null;
  deadline_days?: number | null;
  deadline_text?: string | null;
  is_new?: boolean | null;
  posted_at?: string | null;
  raw?: Record<string, unknown> | null;
  status: string;
  created_at: string;
  updated_at: string;
}

export interface UpsertTaskInput {
  external_id: string;
  url: string;
  title: string;
  description?: string;
  category_id?: number;
  category_slug?: string;
  payment_type?: string;
  budget_text?: string;
  price?: number;
  client_name?: string;
  client_url?: string;
  client_avatar_url?: string;
  application_count?: number;
  contract_status?: string;
  deadline_days?: number;
  deadline_text?: string;
  is_new?: boolean;
  posted_at?: string;
  raw?: Record<string, unknown>;
}

@Injectable()
export class TasksService {
  private readonly logger = new Logger(TasksService.name);

  constructor(private readonly supabase: SupabaseService) {}

  async list(params: {
    status?: string;
    category?: string;
    limit?: number;
    offset?: number;
    platform?: PlatformId;
  }) {
    const limit = Math.min(params.limit ?? 50, 200);
    const offset = params.offset ?? 0;
    const table = getTableMap(params.platform).tasks;

    let query = this.supabase.client
      .from(table)
      .select('*', { count: 'exact' })
      .order('posted_at', { ascending: false, nullsFirst: false })
      .order('created_at', { ascending: false })
      .range(offset, offset + limit - 1);

    if (params.status) query = query.eq('status', params.status);
    if (params.category) query = query.eq('category_slug', params.category);

    const { data, error, count } = await query;
    if (error) throw error;
    return { data: data ?? [], total: count ?? 0, limit, offset };
  }

  async findById(id: string, platform?: PlatformId): Promise<TaskRow> {
    const table = getTableMap(platform).tasks;
    const { data, error } = await this.supabase.client
      .from(table)
      .select('*')
      .eq('id', id)
      .maybeSingle();
    if (error) throw error;
    if (!data) throw new NotFoundException(`task ${id} not found`);
    return data as TaskRow;
  }

  async delete(id: string, platform?: PlatformId): Promise<{ id: string }> {
    const table = getTableMap(platform).tasks;
    const { error } = await this.supabase.client.from(table).delete().eq('id', id);
    if (error) throw error;
    return { id };
  }

  /**
   * Returns the set of external_ids currently stored in this category.
   * The scraper uses this to decide "is this scraped task new?" by simple
   * set membership — a task is new iff its external_id is NOT in this set.
   *
   * Why not max-id watermark? CrowdWorks job ids are mostly monotonic but
   * not strictly: posts can arrive with smaller ids than ones already
   * indexed, because clients reserve / release ids out of order. A max-id
   * cursor silently drops those real new posts. Set membership doesn't.
   */
  async getExistingExternalIds(categorySlug: string, platform?: PlatformId): Promise<Set<string>> {
    const table = getTableMap(platform).tasks;
    const { data, error } = await this.supabase.client
      .from(table)
      .select('external_id')
      .eq('category_slug', categorySlug);
    if (error) throw error;
    return new Set((data ?? []).map((r: any) => r.external_id as string));
  }

  /**
   * Upsert by `external_id`. Returns the newly inserted rows so the caller
   * can react (e.g. draft a proposal).
   */
  async upsertMany(rows: UpsertTaskInput[], platform?: PlatformId): Promise<{ inserted: TaskRow[]; total: number }> {
    if (rows.length === 0) return { inserted: [], total: 0 };
    const table = getTableMap(platform).tasks;

    const externalIds = rows.map((r) => r.external_id);
    const { data: existing, error: exErr } = await this.supabase.client
      .from(table)
      .select('external_id')
      .in('external_id', externalIds);
    if (exErr) throw exErr;

    const existingSet = new Set((existing ?? []).map((r: any) => r.external_id));
    const newRows = rows.filter((r) => !existingSet.has(r.external_id));

    const { data, error } = await this.supabase.client
      .from(table)
      .upsert(rows, { onConflict: 'external_id' })
      .select('*');
    if (error) throw error;

    const inserted = (data ?? []).filter((d: any) =>
      newRows.some((n) => n.external_id === d.external_id),
    ) as TaskRow[];

    this.logger.log(`upserted ${rows.length} tasks (${inserted.length} new)`);
    return { inserted, total: rows.length };
  }

  /**
   * Keep only the `keep` newest tasks within a category, deleting the rest.
   * Returns the number of rows deleted.
   */
  async pruneCategory(category: string, keep = 10, platform?: PlatformId): Promise<number> {
    const table = getTableMap(platform).tasks;
    const { data, error } = await this.supabase.client
      .from(table)
      .select('id')
      .eq('category_slug', category)
      .order('posted_at', { ascending: false, nullsFirst: false })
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
    this.logger.log(`pruned ${ids.length} old tasks from "${category}"`);
    return ids.length;
  }
}
