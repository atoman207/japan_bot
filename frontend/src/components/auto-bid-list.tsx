'use client';

import { useCallback, useEffect, useState } from 'react';
import { Trash2, RefreshCcw, Sparkles, FileText, Send } from 'lucide-react';
import { api, type Proposal } from '@/lib/api';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { formatDate, formatDateTime, cn } from '@/lib/utils';

export function AutoBidList({
  selectedId,
  onSelect,
  refreshKey,
  platform,
}: {
  selectedId?: string | null;
  onSelect: (proposal: Proposal) => void;
  refreshKey?: number;
  platform?: string;
}) {
  const [proposals, setProposals] = useState<Proposal[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pendingDelete, setPendingDelete] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.proposals({ limit: 50, platform });
      setProposals(res.data);
      setError(null);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  }, [platform]);

  useEffect(() => {
    void load();
    const id = setInterval(() => void load(), 30_000);
    return () => clearInterval(id);
  }, [load]);

  // Caller-triggered refresh — pages bump refreshKey after generating or
  // deleting a proposal so the list updates immediately.
  useEffect(() => {
    if (refreshKey === undefined) return;
    void load();
  }, [refreshKey, load]);

  async function onDelete(e: React.MouseEvent, p: Proposal) {
    e.stopPropagation();
    if (!confirm(`Delete this auto-bid for "${p.task?.title ?? 'this task'}"?`)) return;
    const prev = proposals;
    setPendingDelete(p.id);
    setProposals((cur) => cur.filter((x) => x.id !== p.id));
    try {
      await api.deleteProposal(p.id, platform);
    } catch (err) {
      setError((err as Error).message);
      setProposals(prev);
    } finally {
      setPendingDelete(null);
    }
  }

  // Most recent successfully-submitted bid time, surfaced in the header so
  // the operator can see at a glance when the last bid actually landed on
  // CrowdWorks without expanding any modal.
  const lastSentAt = (() => {
    const stamps = proposals
      .filter((p) => p.status === 'sent' && p.sent_at)
      .map((p) => p.sent_at!);
    if (stamps.length === 0) return null;
    return stamps.reduce((a, b) => (a > b ? a : b));
  })();
  const sentCount = proposals.filter((p) => p.status === 'sent').length;

  return (
    <Card className="h-full">
      <CardHeader className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <Sparkles className="h-4 w-4 text-primary" />
          <div>
            <CardTitle>Auto-bids ({proposals.length})</CardTitle>
            {lastSentAt && (
              <p className="mt-0.5 text-[11px] font-medium text-emerald-600">
                Last bid sent: {formatDateTime(lastSentAt)} · {sentCount} total sent
              </p>
            )}
          </div>
        </div>
        <Button size="sm" variant="outline" onClick={() => void load()} disabled={loading}>
          <RefreshCcw className={cn('mr-1 h-3.5 w-3.5', loading && 'animate-spin')} />
          Refresh
        </Button>
      </CardHeader>
      <CardContent className="p-0">
        {error && (
          <p className="px-4 py-2 text-xs text-danger">{error}</p>
        )}

        {!loading && proposals.length === 0 && (
          <div className="flex h-48 flex-col items-center justify-center gap-2 text-sm text-mutedfg">
            <FileText className="h-6 w-6 opacity-50" />
            <p>No auto-bids yet — they'll appear here as the scraper drafts them.</p>
          </div>
        )}

        {proposals.length > 0 && (
          <ul className="max-h-[calc(100vh-220px)] divide-y divide-border overflow-y-auto">
            {proposals.map((p) => (
              <li
                key={p.id}
                role="button"
                tabIndex={0}
                onClick={() => onSelect(p)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    onSelect(p);
                  }
                }}
                className={cn(
                  'group cursor-pointer px-4 py-3 transition-colors hover:bg-muted/60',
                  selectedId === p.id && 'bg-primary/5',
                )}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium text-foreground">
                      {p.task?.title ?? '(task removed)'}
                    </p>
                    {p.status === 'sent' && p.sent_at && (
                      <p className="mt-0.5 inline-flex items-center gap-1 rounded-md bg-emerald-50 px-1.5 py-0.5 text-[11px] font-medium text-emerald-700 ring-1 ring-emerald-200">
                        <Send className="h-3 w-3" />
                        Bid sent at {formatDateTime(p.sent_at)}
                      </p>
                    )}
                    <p className="mt-0.5 line-clamp-2 text-[11px] text-mutedfg leading-relaxed">
                      {p.content.split('\n').filter((s) => s.trim()).slice(0, 2).join(' ').slice(0, 160)}
                    </p>
                    <div className="mt-1.5 flex flex-wrap items-center gap-2 text-[10px] text-mutedfg">
                      <Badge variant={statusVariant(p.status)}>{p.status}</Badge>
                      <span>{p.model ?? '—'}</span>
                      <span>·</span>
                      <span title={`drafted ${formatDate(p.created_at)}`}>
                        drafted {formatDate(p.created_at)}
                      </span>
                      {p.task?.budget_text && (<>
                        <span>·</span>
                        <span>{p.task.budget_text}</span>
                      </>)}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={(e) => onDelete(e, p)}
                    disabled={pendingDelete === p.id}
                    className="invisible inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md border border-border bg-background text-mutedfg hover:bg-danger hover:text-white hover:border-danger group-hover:visible"
                    aria-label="Delete auto-bid"
                    title="Delete this auto-bid"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}

function statusVariant(s: string): 'default' | 'success' | 'warn' | 'error' | 'muted' {
  switch (s) {
    case 'sent':     return 'success';
    case 'approved': return 'success';
    case 'rejected': return 'error';
    case 'failed':   return 'error';
    case 'draft':    return 'default';
    default:         return 'muted';
  }
}
