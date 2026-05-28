import { Injectable, Logger } from '@nestjs/common';
import { SupabaseService } from '../supabase/supabase.service';
import { getTableMap, type PlatformId } from '../platform/platform';

export interface BlockListEntry {
  id: string;
  client_name: string;
  client_url: string | null;
  notes: string | null;
  created_at: string;
}

@Injectable()
export class BlockListService {
  private readonly logger = new Logger(BlockListService.name);

  /**
   * Per-platform in-memory mirror of the block list, NORMALISED.
   * Keyed by platform so CrowdWorks / Lancers / Coconala each have their
   * own independent blocklist. Each entry has been through `normaliseName()`
   * so comparisons are case- / whitespace- / half-vs-full-width-insensitive.
   */
  private normalisedCache: Record<string, { entries: string[]; at: number }> = {};
  private readonly NAME_TTL_MS = 30_000;

  constructor(private readonly supabase: SupabaseService) {}

  /**
   * Aggressively normalise a client name so the block-list filter
   * matches across CrowdWorks formatting quirks:
   *   - Full-width to half-width (NFKC) — handles ＡＢＣ vs ABC, （株）vs (株)
   *   - Lowercase ASCII
   *   - Strip all whitespace (full- and half-width)
   *   - Strip common decorative punctuation: ()（）「」『』【】・・，、,
   * Result is a comparison key only — the original casing is preserved
   * in the DB row.
   */
  static normaliseName(raw: string): string {
    return raw
      .normalize('NFKC')
      .toLowerCase()
      .replace(/[\s　]+/g, '')
      .replace(/[(){}\[\]「」『』【】・，、,.。·]/g, '');
  }

  async list(platform?: PlatformId): Promise<BlockListEntry[]> {
    const table = getTableMap(platform).block_list;
    const { data, error } = await this.supabase.client
      .from(table)
      .select('*')
      .order('created_at', { ascending: false });
    if (error) throw error;
    return (data ?? []) as BlockListEntry[];
  }

  /**
   * Returns the normalised block-list entries (deduped, non-empty).
   * The scraper compares each scraped client_name to these via
   * BIDIRECTIONAL substring after normalisation — see
   * `isClientBlocked()` below.
   */
  async listNormalised(platform?: PlatformId): Promise<string[]> {
    const key = platform ?? 'crowdworks';
    const cached = this.normalisedCache[key];
    if (cached && Date.now() - cached.at < this.NAME_TTL_MS) {
      return cached.entries;
    }
    const rows = await this.list(platform);
    const seen = new Set<string>();
    const out: string[] = [];
    for (const r of rows) {
      const k = BlockListService.normaliseName(r.client_name);
      if (k && !seen.has(k)) {
        seen.add(k);
        out.push(k);
      }
    }
    this.normalisedCache[key] = { entries: out, at: Date.now() };
    return out;
  }

  /**
   * True iff `clientName` is matched by any block-list entry.
   * BIDIRECTIONAL substring on normalised names: either direction wins.
   * Example: block-list entry "株式会社XYZ" blocks scraped client
   * "株式会社XYZホールディングス" (entry ⊂ scraped), and entry
   * "ホールディングス" also blocks "株式会社XYZホールディングス"
   * (entry ⊂ scraped). The reverse direction (scraped ⊂ entry) also
   * matches so a short scraped name can be blocked by a longer entry.
   */
  async isClientBlocked(clientName: string | null | undefined, platform?: PlatformId): Promise<boolean> {
    if (!clientName) return false;
    const needle = BlockListService.normaliseName(clientName);
    if (!needle) return false;
    const list = await this.listNormalised(platform);
    for (const entry of list) {
      if (needle.includes(entry) || entry.includes(needle)) return true;
    }
    return false;
  }

  /** Push a refresh now (used after add/remove). Clears every platform's cache. */
  invalidateNameCache() {
    this.normalisedCache = {};
  }

  /**
   * Insert a client into the block list and immediately delete any existing
   * tasks from that client so the dashboard reflects the rule at once.
   *
   * Purge uses the SAME bidirectional substring match the scraper uses, so
   * an entry like "株式XYZ" purges (and continues to block) every existing
   * task posted by "株式会社XYZホールディングス" / "ＸＹＺ株式会社" etc.
   */
  async add(clientName: string, clientUrl?: string, notes?: string, platform?: PlatformId): Promise<BlockListEntry> {
    const trimmed = clientName.trim();
    if (!trimmed) throw new Error('client_name is required');
    const tables = getTableMap(platform);

    const { data, error } = await this.supabase.client
      .from(tables.block_list)
      .upsert(
        { client_name: trimmed, client_url: clientUrl ?? null, notes: notes ?? null },
        { onConflict: 'client_name' },
      )
      .select('*')
      .single();
    if (error) throw error;

    this.invalidateNameCache();

    try {
      const { data: tasks, error: listErr } = await this.supabase.client
        .from(tables.tasks)
        .select('id, client_name');
      if (listErr) throw listErr;
      const needle = BlockListService.normaliseName(trimmed);
      const ids = (tasks ?? [])
        .filter((t: any) => {
          const name = t.client_name ?? '';
          const key = BlockListService.normaliseName(name);
          if (!key || !needle) return false;
          return key.includes(needle) || needle.includes(key);
        })
        .map((t: any) => t.id);
      if (ids.length > 0) {
        const { error: delErr } = await this.supabase.client
          .from(tables.tasks)
          .delete()
          .in('id', ids);
        if (delErr) throw delErr;
        this.logger.log(`blocked "${trimmed}" — purged ${ids.length} existing tasks`);
      }
    } catch (err) {
      this.logger.warn(`purge after block failed: ${(err as Error).message}`);
    }

    await this.supabase.log('info', 'block_list', `add "${trimmed}"`);
    return data as BlockListEntry;
  }

  async removeById(id: string, platform?: PlatformId): Promise<void> {
    const table = getTableMap(platform).block_list;
    const { data, error } = await this.supabase.client
      .from(table)
      .delete()
      .eq('id', id)
      .select('client_name')
      .maybeSingle();
    if (error) throw error;
    this.invalidateNameCache();
    if (data) {
      await this.supabase.log('info', 'block_list', `remove "${(data as any).client_name}"`);
    }
  }

  async clear(platform?: PlatformId): Promise<{ deleted: number }> {
    const table = getTableMap(platform).block_list;
    const { data, error } = await this.supabase.client
      .from(table)
      .delete()
      .not('id', 'is', null)
      .select('id');
    if (error) throw error;
    this.invalidateNameCache();
    const deleted = (data ?? []).length;
    await this.supabase.log('info', 'block_list', `clear — removed ${deleted}`);
    return { deleted };
  }
}
