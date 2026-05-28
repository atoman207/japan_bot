'use client';

import { useEffect, useState } from 'react';
import {
  X, ExternalLink, JapaneseYen, Clock3, RefreshCcw,
  CheckCircle2, Send, Upload, Save, Trash2,
} from 'lucide-react';
import { api, type Proposal, type Task } from '@/lib/api';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Avatar } from '@/components/avatar';
import { formatDate, formatDateTime, formatYen } from '@/lib/utils';
import { getPlatform, type PlatformId } from '@/lib/platforms';

export function AutoBidDetailModal({
  proposalId,
  onClose,
  onChange,
  platform,
}: {
  proposalId: string | null;
  onClose: () => void;
  onChange?: () => void;
  platform?: string;
}) {
  const [proposal, setProposal] = useState<Proposal | null>(null);
  const [task, setTask] = useState<Task | null>(null);
  const [contentDraft, setContentDraft] = useState('');
  const [bidAmountDraft, setBidAmountDraft] = useState('');
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  // Esc to close
  useEffect(() => {
    if (!proposalId) return;
    function onKey(e: KeyboardEvent) { if (e.key === 'Escape') onClose(); }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [proposalId, onClose]);

  // Load proposal + its task on open
  useEffect(() => {
    if (!proposalId) {
      setProposal(null);
      setTask(null);
      return;
    }
    let cancel = false;
    setLoading(true);
    setMessage(null);
    (async () => {
      try {
        const p = await api.proposal(proposalId, platform);
        if (cancel) return;
        setProposal(p);
        setContentDraft(p.content ?? '');
        setBidAmountDraft(p.bid_amount ?? '');
        if (p.task_id) {
          try {
            const t = await api.task(p.task_id, platform);
            if (!cancel) setTask(t);
          } catch { /* task may have been pruned — silently ignore */ }
        }
      } catch (err) {
        if (!cancel) setMessage((err as Error).message);
      } finally {
        if (!cancel) setLoading(false);
      }
    })();
    return () => { cancel = true; };
  }, [proposalId]);

  if (!proposalId) return null;
  const platformLabel = platform ? getPlatform(platform as PlatformId).label : 'CrowdWorks';

  async function withBusy(name: string, fn: () => Promise<unknown>, onSuccess?: string) {
    setBusy(name);
    setMessage(null);
    try {
      await fn();
      if (onSuccess) setMessage(onSuccess);
      onChange?.();
    } catch (err) {
      setMessage(`✗ ${(err as Error).message}`);
    } finally {
      setBusy(null);
    }
  }

  async function regenerate() {
    if (!proposal) return;
    if (!confirm('Regenerate this bid? The current text will be overwritten and one OpenAI call will be used.')) return;
    await withBusy(
      'regenerate',
      async () => {
        const res = await api.generateProposal(proposal.task_id, { force: true, platform });
        const fresh = res.data[0];
        if (fresh) {
          setProposal(fresh);
          setContentDraft(fresh.content ?? '');
          setBidAmountDraft(fresh.bid_amount ?? '');
        }
      },
      'Regenerated.',
    );
  }

  async function save() {
    if (!proposal) return;
    await withBusy('save', async () => {
      const next = await api.updateProposal(proposal.id, {
        content: contentDraft,
        bid_amount: bidAmountDraft || null,
      }, platform);
      setProposal(next);
    }, 'Saved.');
  }

  async function approve() {
    if (!proposal) return;
    await withBusy('approve', async () => {
      const next = await api.approveProposal(proposal.id, platform);
      setProposal(next);
    }, 'Approved.');
  }

  async function reject() {
    if (!proposal) return;
    await withBusy('reject', async () => {
      const next = await api.rejectProposal(proposal.id, platform);
      setProposal(next);
    }, 'Rejected.');
  }

  async function markSent() {
    if (!proposal) return;
    await withBusy('mark-sent', async () => {
      const next = await api.markProposalSent(proposal.id, platform);
      setProposal(next);
    }, 'Marked as sent.');
  }

  async function submitToCw() {
    if (!proposal) return;
    setMessage(`Submitting to ${platformLabel} — this can take 20–40 seconds…`);
    await withBusy('submit', async () => {
      const r = await api.submitProposal(proposal.id, platform);
      if (r.ok) {
        setMessage(`✓ ${r.message}`);
        const fresh = await api.proposal(proposal.id, platform);
        setProposal(fresh);
      } else {
        setMessage(`✗ ${r.message}`);
      }
    });
  }

  async function destroy() {
    if (!proposal) return;
    if (!confirm('Delete this auto-bid?')) return;
    await withBusy('delete', async () => {
      await api.deleteProposal(proposal.id, platform);
      onClose();
    });
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
      onClick={onClose}
    >
      <div
        className="flex max-h-[92vh] w-full max-w-4xl flex-col overflow-hidden rounded-xl bg-background shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <header className="flex items-start justify-between gap-3 border-b border-border px-6 py-4">
          <div className="min-w-0">
            <p className="text-[11px] uppercase tracking-wide text-mutedfg">Auto-bid</p>
            <h2 className="mt-1 truncate text-lg font-semibold leading-tight">
              {task?.title ?? proposal?.task?.title ?? '(task removed)'}
            </h2>
            {task && (
              <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-mutedfg">
                <Avatar name={task.client_name} src={task.client_avatar_url} size={22} />
                <span className="font-medium text-foreground/80">{task.client_name ?? '—'}</span>
                <span>·</span>
                <span>posted {formatDate(task.posted_at)}</span>
                {proposal && (
                  <>
                    <span>·</span>
                    <Badge variant={statusVariant(proposal.status)}>{proposal.status}</Badge>
                  </>
                )}
              </div>
            )}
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

        <div className="grid flex-1 grid-cols-1 gap-0 overflow-hidden lg:grid-cols-2">
          {/* Task panel */}
          <section className="overflow-y-auto border-b border-border bg-muted/30 px-6 py-5 lg:border-b-0 lg:border-r">
            <h3 className="text-[11px] font-medium uppercase tracking-wide text-mutedfg">
              Client's project
            </h3>
            {!task && !loading && (
              <p className="mt-2 text-sm text-mutedfg">
                Task no longer in the database (pruned). Only the saved bid is shown.
              </p>
            )}
            {task && (
              <div className="mt-3 space-y-3 text-sm">
                <dl className="grid grid-cols-2 gap-3 text-xs">
                  <Field
                    label="Payment"
                    value={
                      task.payment_type === 'hourly' ? '時間単価'
                      : task.payment_type === 'fixed_price' ? '固定報酬'
                      : '—'
                    }
                  />
                  <Field
                    label="Price"
                    value={
                      <span className="inline-flex items-center gap-1">
                        <JapaneseYen className="h-3.5 w-3.5" />
                        {task.price != null ? formatYen(task.price) : (task.budget_text ?? '—')}
                      </span>
                    }
                  />
                  <Field label="Applications" value={task.application_count ?? '—'} />
                  <Field label="Contract" value={task.contract_status ?? '—'} />
                  <Field
                    label="Deadline"
                    value={
                      <span className="inline-flex items-center gap-1">
                        <Clock3 className="h-3.5 w-3.5" />
                        {task.deadline_days != null ? `あと ${task.deadline_days} 日` : (task.deadline_text ?? '—')}
                      </span>
                    }
                  />
                  <Field label="External ID" value={task.external_id} />
                </dl>

                <div>
                  <p className="text-[11px] font-medium uppercase tracking-wide text-mutedfg">Description</p>
                  <p className="mt-1 whitespace-pre-wrap text-sm leading-6">
                    {task.description || '(no description)'}
                  </p>
                </div>

                <a
                  href={task.url}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 text-xs font-medium text-primary hover:underline"
                >
                  View on {platformLabel}
                  <ExternalLink className="h-3 w-3" />
                </a>
              </div>
            )}
          </section>

          {/* Bid panel */}
          <section className="overflow-y-auto px-6 py-5">
            <h3 className="text-[11px] font-medium uppercase tracking-wide text-mutedfg">
              Generated bid
            </h3>

            <label className="mt-3 block text-[11px] font-medium uppercase tracking-wide text-mutedfg">
              Bid amount (JPY)
            </label>
            <input
              type="text"
              value={bidAmountDraft}
              onChange={(e) => setBidAmountDraft(e.target.value)}
              placeholder={task?.price ? String(task.price) : 'auto'}
              className="mt-1 w-full rounded-md border border-border bg-background px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-primary/40"
            />

            <label className="mt-3 block text-[11px] font-medium uppercase tracking-wide text-mutedfg">
              Proposal text
            </label>
            <textarea
              value={contentDraft}
              onChange={(e) => setContentDraft(e.target.value)}
              rows={18}
              className="mt-1 min-h-[300px] w-full rounded-md border border-border bg-background p-3 text-sm leading-7 focus:outline-none focus:ring-2 focus:ring-primary/40"
            />

            {proposal && (
              <div className="mt-2 space-y-0.5">
                <p className="text-[11px] text-mutedfg">
                  drafted {formatDate(proposal.created_at)} · model {proposal.model ?? '—'} · {(proposal.content ?? '').length.toLocaleString('en-US')} chars
                </p>
                {proposal.status === 'sent' && proposal.sent_at && (
                  <p className="text-[11px] font-medium text-emerald-600">
                    ✓ submitted to CrowdWorks at {formatDateTime(proposal.sent_at)}
                  </p>
                )}
              </div>
            )}
            {message && (
              <p className="mt-2 text-xs text-mutedfg">{message}</p>
            )}
          </section>
        </div>

        <footer className="flex flex-wrap items-center justify-between gap-2 border-t border-border bg-muted/40 px-6 py-3">
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="outline" onClick={regenerate} disabled={busy !== null}>
              {busy === 'regenerate' ? (
                <><RefreshCcw className="mr-1 h-3.5 w-3.5 animate-spin" /> Regenerating…</>
              ) : (
                <><RefreshCcw className="mr-1 h-3.5 w-3.5" /> Regenerate</>
              )}
            </Button>
            <Button size="sm" onClick={save} disabled={busy !== null}>
              {busy === 'save' ? 'Saving…' : (<><Save className="mr-1 h-3.5 w-3.5" /> Save</>)}
            </Button>
            <Button size="sm" variant="outline" onClick={approve} disabled={busy !== null || proposal?.status === 'approved'}>
              {busy === 'approve' ? '…' : (<><CheckCircle2 className="mr-1 h-3.5 w-3.5" /> Approve</>)}
            </Button>
            <Button size="sm" onClick={submitToCw} disabled={busy !== null || proposal?.status === 'sent'}>
              {busy === 'submit' ? 'Submitting…' : (<><Upload className="mr-1 h-3.5 w-3.5" /> Submit to {platformLabel}</>)}
            </Button>
            <Button size="sm" variant="outline" onClick={markSent} disabled={busy !== null || proposal?.status === 'sent'}>
              {busy === 'mark-sent' ? '…' : (<><Send className="mr-1 h-3.5 w-3.5" /> Mark sent</>)}
            </Button>
          </div>
          <div className="flex gap-2">
            <Button size="sm" variant="outline" onClick={reject} disabled={busy !== null || proposal?.status === 'rejected'}>
              Reject
            </Button>
            <Button size="sm" variant="destructive" onClick={destroy} disabled={busy !== null}>
              <Trash2 className="mr-1 h-3.5 w-3.5" /> Delete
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
