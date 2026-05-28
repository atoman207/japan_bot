'use client';

import { useEffect, useState } from 'react';
import { Trash2, X, Plus, AlertCircle, ShieldOff, ExternalLink } from 'lucide-react';
import { api, type BlockListEntry } from '@/lib/api';
import { Button } from '@/components/ui/button';
import { formatDate } from '@/lib/utils';

export function BlockListModal({
  open,
  onClose,
  onChange,
  platform,
}: {
  open: boolean;
  onClose: () => void;
  onChange?: () => void;
  platform?: string;
}) {
  const [entries, setEntries] = useState<BlockListEntry[] | null>(null);
  const [adding, setAdding] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setError(null);
    setBusy('load');
    api.blockList(platform)
      .then((rows) => setEntries(rows))
      .catch((err) => setError((err as Error).message))
      .finally(() => setBusy(null));
  }, [open]);

  useEffect(() => {
    if (!open) return;
    function onKey(e: KeyboardEvent) { if (e.key === 'Escape') onClose(); }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  async function add() {
    const name = adding.trim();
    if (!name) return;
    setError(null);
    setBusy('add');
    try {
      const created = await api.addToBlockList({ client_name: name }, platform);
      setEntries((cur) => {
        if (!cur) return [created];
        // dedup by id
        const without = cur.filter((e) => e.id !== created.id);
        return [created, ...without];
      });
      setAdding('');
      onChange?.();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(null);
    }
  }

  async function remove(id: string) {
    setError(null);
    setBusy(`del-${id}`);
    try {
      await api.removeFromBlockList(id, platform);
      setEntries((cur) => (cur ?? []).filter((e) => e.id !== id));
      onChange?.();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(null);
    }
  }

  async function clearAll() {
    if (!confirm('Remove every entry from the block list? Tasks from these clients will reappear on the next scrape.')) return;
    setError(null);
    setBusy('clear');
    try {
      await api.clearBlockList(platform);
      setEntries([]);
      onChange?.();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(null);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
      onClick={onClose}
    >
      <div
        className="flex max-h-[85vh] w-full max-w-xl flex-col overflow-hidden rounded-xl bg-background shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <header className="flex items-start justify-between gap-3 border-b border-border bg-background px-5 py-4">
          <div className="flex items-center gap-2">
            <ShieldOff className="h-5 w-5 text-danger" />
            <div>
              <h2 className="text-base font-semibold">Blacklist</h2>
              <p className="text-[11px] text-mutedfg">
                {entries ? `${entries.length} client${entries.length === 1 ? '' : 's'} blocked` : 'Loading…'}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-md p-1.5 text-mutedfg hover:bg-muted hover:text-foreground"
            aria-label="Close"
          >
            <X className="h-4 w-4" />
          </button>
        </header>

        <div className="px-5 pt-4">
          <p className="text-xs text-mutedfg">
            Tasks posted by these clients are hidden everywhere — they won't appear on any tab,
            and existing rows are deleted as soon as you add a client here.
          </p>

          <div className="mt-3 flex gap-2">
            <input
              type="text"
              value={adding}
              onChange={(e) => setAdding(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') add(); }}
              placeholder="Client name (e.g. 吉田合同会社)"
              className="flex-1 rounded-md border border-border bg-background px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-primary/40"
              disabled={busy === 'add'}
            />
            <Button size="sm" onClick={add} disabled={!adding.trim() || busy === 'add'}>
              <Plus className="mr-1 h-3.5 w-3.5" />
              Add
            </Button>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto px-5 py-4">
          {error && (
            <p className="mb-3 inline-flex items-start gap-1.5 text-xs text-danger">
              <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              {error}
            </p>
          )}

          {busy === 'load' && <p className="text-sm text-mutedfg">Loading…</p>}

          {!busy && entries && entries.length === 0 && (
            <p className="text-sm text-mutedfg">No blocked clients yet.</p>
          )}

          {entries && entries.length > 0 && (
            <ul className="divide-y divide-border rounded-md border border-border">
              {entries.map((e) => (
                <li key={e.id} className="flex items-center justify-between gap-3 px-3 py-2 text-sm">
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <p className="truncate font-medium">{e.client_name}</p>
                      {e.client_url && (
                        <a
                          href={e.client_url}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex shrink-0 items-center text-mutedfg hover:text-primary"
                          title="Open client profile on CrowdWorks"
                          onClick={(ev) => ev.stopPropagation()}
                        >
                          <ExternalLink className="h-3 w-3" />
                        </a>
                      )}
                    </div>
                    <p className="text-[11px] text-mutedfg">added {formatDate(e.created_at)}</p>
                  </div>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => remove(e.id)}
                    disabled={busy === `del-${e.id}`}
                    title={`Remove "${e.client_name}" from the blacklist`}
                  >
                    {busy === `del-${e.id}` ? '…' : <Trash2 className="h-3.5 w-3.5" />}
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </div>

        <footer className="flex items-center justify-between gap-3 border-t border-border bg-muted/40 px-5 py-3">
          <span className="text-[11px] text-mutedfg">
            {entries ? `${entries.length} blocked` : ''}
          </span>
          <Button
            size="sm"
            variant="destructive"
            onClick={clearAll}
            disabled={!entries || entries.length === 0 || busy === 'clear'}
          >
            {busy === 'clear' ? 'Clearing…' : (
              <><Trash2 className="mr-1 h-3.5 w-3.5" /> Clear all</>
            )}
          </Button>
        </footer>
      </div>
    </div>
  );
}
