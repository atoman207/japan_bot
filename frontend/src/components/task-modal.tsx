'use client';

import { useEffect, useState } from 'react';
import { X, ExternalLink, JapaneseYen, Clock3, RefreshCcw, Sparkles } from 'lucide-react';
import { api, type Task } from '@/lib/api';
import { Avatar } from '@/components/avatar';
import { Button } from '@/components/ui/button';
import { formatDate, formatYen } from '@/lib/utils';
import { getPlatform, type PlatformId } from '@/lib/platforms';

type FullTask = Task & { description_full?: string | null };

export function TaskModal({
  task,
  onClose,
  onBidReady,
  platform,
}: {
  task: Task | null;
  onClose: () => void;
  onBidReady?: (proposalId: string) => void;
  platform?: string;
}) {
  const [details, setDetails] = useState<FullTask | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [existingProposalId, setExistingProposalId] = useState<string | null>(null);
  const [generating, setGenerating] = useState(false);
  const [genError, setGenError] = useState<string | null>(null);

  // Close on Esc
  useEffect(() => {
    if (!task) return;
    function onKey(e: KeyboardEvent) { if (e.key === 'Escape') onClose(); }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [task, onClose]);

  // Fetch full content + check for an existing proposal on open.
  useEffect(() => {
    if (!task) { setDetails(null); setExistingProposalId(null); return; }
    let cancelled = false;
    setDetails(task as FullTask);
    setError(null);
    setGenError(null);
    setLoading(true);
    (async () => {
      try {
        const full = await api.taskDetails(task.id, task.url, platform);
        if (!cancelled) setDetails(full);
      } catch (err) {
        if (!cancelled) setError((err as Error).message);
      } finally {
        if (!cancelled) setLoading(false);
      }
      try {
        const res = await api.proposals({ task_id: task.id, limit: 1, platform });
        if (!cancelled && res.data[0]) setExistingProposalId(res.data[0].id);
      } catch { /* ignore */ }
    })();
    return () => { cancelled = true; };
  }, [task?.id]);

  if (!task) return null;
  const data: FullTask = details ?? (task as FullTask);
  const description = data.description_full || data.description || '';
  const platformLabel = platform ? getPlatform(platform as PlatformId).label : 'CrowdWorks';

  async function generateBid() {
    if (!task) return;
    setGenerating(true);
    setGenError(null);
    try {
      const res = await api.generateProposal(task.id, { platform });
      const proposalId = res.data[0]?.id ?? existingProposalId;
      if (proposalId && onBidReady) {
        onBidReady(proposalId);
        onClose();
      }
    } catch (err) {
      setGenError((err as Error).message);
    } finally {
      setGenerating(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
      onClick={onClose}
    >
      <div
        className="flex max-h-[88vh] w-full max-w-3xl flex-col overflow-hidden rounded-xl bg-background shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <header className="flex items-start justify-between gap-3 border-b border-border bg-background px-6 py-4">
          <div className="min-w-0">
            <p className="text-[11px] uppercase tracking-wide text-mutedfg">{platformLabel} job</p>
            <h2 className="mt-1 text-lg font-semibold leading-tight">{data.title}</h2>
            <div className="mt-2 flex items-center gap-2 text-xs text-mutedfg">
              <Avatar name={data.client_name} src={data.client_avatar_url} size={22} />
              <span className="font-medium text-foreground/80">{data.client_name ?? '—'}</span>
              <span>·</span>
              <span>posted {formatDate(data.posted_at)}</span>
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

        <div className="flex-1 overflow-y-auto px-6 py-5">
          <dl className="grid grid-cols-2 gap-3 text-xs sm:grid-cols-3">
            <Field
              label="Payment"
              value={
                data.payment_type === 'hourly' ? '時間単価'
                : data.payment_type === 'fixed_price' ? '固定報酬'
                : '—'
              }
            />
            <Field
              label="Price"
              value={
                <span className="inline-flex items-center gap-1">
                  <JapaneseYen className="h-3.5 w-3.5" />
                  {data.price != null ? formatYen(data.price) : (data.budget_text ?? '—')}
                </span>
              }
            />
            <Field label="Applications" value={data.application_count ?? '—'} />
            <Field label="Contract status" value={data.contract_status ?? '—'} />
            <Field
              label="Deadline"
              value={
                <span className="inline-flex items-center gap-1">
                  <Clock3 className="h-3.5 w-3.5" />
                  {data.deadline_days != null ? `あと ${data.deadline_days} 日` : (data.deadline_text ?? '—')}
                </span>
              }
            />
            <Field label="External ID" value={data.external_id} />
          </dl>

          <section className="mt-5">
            <div className="flex items-center justify-between">
              <p className="text-xs font-medium text-mutedfg">Description</p>
              {loading && (
                <span className="inline-flex items-center gap-1 text-[11px] text-mutedfg">
                  <RefreshCcw className="h-3 w-3 animate-spin" />
                  fetching full content…
                </span>
              )}
            </div>
            {description ? (
              <p className="mt-2 whitespace-pre-wrap text-sm leading-7">{description}</p>
            ) : (
              <p className="mt-2 text-sm text-mutedfg">No description available.</p>
            )}
            {error && (
              <p className="mt-2 text-[11px] text-danger">
                Couldn't load full content: {error}
              </p>
            )}
          </section>
        </div>

        <footer className="flex flex-wrap items-center justify-between gap-3 border-t border-border bg-muted/40 px-6 py-3">
          <div className="flex flex-col gap-1">
            <span className="text-[11px] text-mutedfg">
              {data.description_full && data.description_full.length > (task.description?.length ?? 0)
                ? `Full content (${data.description_full.length.toLocaleString()} chars)`
                : 'Listing preview'}
            </span>
            {genError && <span className="text-[11px] text-danger">{genError}</span>}
          </div>
          <div className="flex items-center gap-2">
            <a
              href={data.url}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 text-sm font-medium text-primary hover:underline"
            >
              View on {platformLabel}
              <ExternalLink className="h-3.5 w-3.5" />
            </a>
            <Button
              size="sm"
              onClick={generateBid}
              disabled={generating}
              title="One OpenAI call (or zero if a draft already exists)"
            >
              {generating ? (
                <><RefreshCcw className="mr-1 h-3.5 w-3.5 animate-spin" /> Working…</>
              ) : existingProposalId ? (
                <><Sparkles className="mr-1 h-3.5 w-3.5" /> Open existing bid</>
              ) : (
                <><Sparkles className="mr-1 h-3.5 w-3.5" /> Generate bid</>
              )}
            </Button>
          </div>
        </footer>
      </div>
    </div>
  );
}

function Field({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div>
      <dt className="text-mutedfg">{label}</dt>
      <dd className="mt-0.5 font-medium text-foreground">{value}</dd>
    </div>
  );
}
