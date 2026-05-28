'use client';

import { useEffect, useState } from 'react';
import { Send, RefreshCcw, Sparkles, CheckCircle2, Upload, AlertCircle } from 'lucide-react';
import { api, type Task, type Proposal } from '@/lib/api';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { formatDate } from '@/lib/utils';

export function BidForm({ task }: { task: Task | null }) {
  const [proposal, setProposal] = useState<Proposal | null>(null);
  const [content, setContent] = useState('');
  const [bidAmount, setBidAmount] = useState('');
  const [deliveryDays, setDeliveryDays] = useState('');
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  useEffect(() => {
    if (!task) {
      setProposal(null);
      setContent('');
      setBidAmount('');
      setDeliveryDays('');
      setMessage(null);
      return;
    }
    let cancel = false;
    setLoading(true);
    setMessage(null);
    (async () => {
      try {
        const res = await api.proposals({ task_id: task.id, limit: 1 });
        if (cancel) return;
        const p = res.data[0] ?? null;
        setProposal(p);
        setContent(p?.content ?? '');
        setBidAmount(p?.bid_amount ?? (task.price != null ? String(task.price) : ''));
        setDeliveryDays(p?.delivery_days != null ? String(p.delivery_days) : '');
      } catch (err) {
        if (!cancel) setMessage((err as Error).message);
      } finally {
        if (!cancel) setLoading(false);
      }
    })();
    return () => { cancel = true; };
  }, [task?.id]);

  async function regenerate() {
    if (!task) return;
    setBusy('generate');
    setMessage(null);
    try {
      const res = await api.generateProposal(task.id);
      const p = res.data[0] ?? null;
      setProposal(p);
      setContent(p?.content ?? '');
      setMessage('Proposal generated.');
    } catch (err) {
      setMessage((err as Error).message);
    } finally {
      setBusy(null);
    }
  }

  async function approve() {
    if (!proposal) return;
    setBusy('approve');
    setMessage(null);
    try {
      const next = await api.approveProposal(proposal.id);
      setProposal(next);
      setMessage('Approved.');
    } catch (err) {
      setMessage((err as Error).message);
    } finally {
      setBusy(null);
    }
  }

  async function markSent() {
    if (!proposal) return;
    setBusy('send');
    setMessage(null);
    try {
      const next = await api.markProposalSent(proposal.id);
      setProposal(next);
      setMessage('Marked as sent.');
    } catch (err) {
      setMessage((err as Error).message);
    } finally {
      setBusy(null);
    }
  }

  async function submitToCrowdWorks() {
    if (!proposal) return;
    setBusy('submit');
    setMessage('Submitting to CrowdWorks — this can take 20-40 seconds…');
    try {
      const res = await api.submitProposal(proposal.id);
      if (res.ok) {
        setMessage(`✓ Submitted. ${res.message}`);
        // Reflect the new "sent" status; refetch in case backend wrote
        // additional metadata (sent_at, etc.)
        try {
          const list = await api.proposals({ task_id: proposal.task_id, limit: 1 });
          if (list.data[0]) setProposal(list.data[0]);
        } catch { /* ignore */ }
      } else {
        setMessage(`✗ ${res.message}`);
      }
    } catch (err) {
      setMessage(`✗ ${(err as Error).message}`);
    } finally {
      setBusy(null);
    }
  }

  if (!task) {
    return (
      <Card className="h-full">
        <CardHeader><CardTitle>Auto-bid</CardTitle></CardHeader>
        <CardContent>
          <div className="flex h-64 items-center justify-center rounded-md border border-dashed border-border text-sm text-mutedfg">
            Select a task on the left to draft a proposal.
          </div>
        </CardContent>
      </Card>
    );
  }

  return (
    <Card className="h-full">
      <CardHeader className="flex items-center justify-between gap-3">
        <div className="min-w-0">
          <CardTitle className="truncate">Auto-bid</CardTitle>
          <p className="truncate text-xs text-mutedfg">{task.title}</p>
        </div>
        {proposal && (
          <Badge variant={proposal.status === 'sent' ? 'success' : proposal.status === 'approved' ? 'success' : 'default'}>
            {proposal.status}
          </Badge>
        )}
      </CardHeader>

      <CardContent className="space-y-3">
        {loading ? (
          <p className="text-sm text-mutedfg">Loading…</p>
        ) : (
          <>
            <Field label="Bid amount (JPY)">
              <input
                type="number"
                value={bidAmount}
                onChange={(e) => setBidAmount(e.target.value)}
                placeholder={task.price ? String(task.price) : 'auto'}
                className="w-full rounded-md border border-border bg-background px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-primary/40"
              />
            </Field>

            <Field label="Delivery (days)">
              <input
                type="number"
                value={deliveryDays}
                onChange={(e) => setDeliveryDays(e.target.value)}
                placeholder="e.g. 3"
                className="w-full rounded-md border border-border bg-background px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-primary/40"
              />
            </Field>

            <Field label="Proposal text">
              <textarea
                value={content}
                onChange={(e) => setContent(e.target.value)}
                rows={9}
                placeholder="提案文…"
                className="min-h-[200px] w-full rounded-md border border-border bg-background p-3 text-sm leading-6 focus:outline-none focus:ring-2 focus:ring-primary/40"
              />
            </Field>

            {proposal && (
              <p className="text-[11px] text-mutedfg">
                drafted {formatDate(proposal.created_at)} · model {proposal.model ?? '—'}
              </p>
            )}

            {message && <p className="text-xs text-mutedfg">{message}</p>}

            <div className="flex flex-wrap gap-2 pt-2">
              <Button size="sm" variant="outline" disabled={busy !== null} onClick={regenerate}>
                {busy === 'generate' ? (
                  <><RefreshCcw className="mr-1 h-3.5 w-3.5 animate-spin" /> Generating…</>
                ) : (
                  <><Sparkles className="mr-1 h-3.5 w-3.5" /> {proposal ? 'Regenerate' : 'Generate'}</>
                )}
              </Button>
              <Button
                size="sm"
                disabled={busy !== null || !proposal || proposal?.status === 'sent'}
                onClick={submitToCrowdWorks}
                title="Logs into CrowdWorks via Playwright and submits this bid"
              >
                {busy === 'submit' ? (
                  <><RefreshCcw className="mr-1 h-3.5 w-3.5 animate-spin" /> Submitting…</>
                ) : (
                  <><Upload className="mr-1 h-3.5 w-3.5" /> Submit to CrowdWorks</>
                )}
              </Button>
              <Button size="sm" variant="outline" disabled={busy !== null || !proposal} onClick={approve}>
                {busy === 'approve' ? 'Approving…' : (
                  <><CheckCircle2 className="mr-1 h-3.5 w-3.5" /> Approve</>
                )}
              </Button>
              <Button size="sm" variant="outline" disabled={busy !== null || !proposal} onClick={markSent}>
                {busy === 'send' ? 'Saving…' : (
                  <><Send className="mr-1 h-3.5 w-3.5" /> Mark sent</>
                )}
              </Button>
            </div>

            {proposal?.status === 'failed' && (
              <div className="mt-1 inline-flex items-start gap-1.5 text-[11px] text-danger">
                <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                <span>Last submission failed — check backend logs / screenshot, then click Submit again.</span>
              </div>
            )}
          </>
        )}
      </CardContent>
    </Card>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <label className="block text-[11px] font-medium uppercase tracking-wide text-mutedfg">
        {label}
      </label>
      <div className="mt-1">{children}</div>
    </div>
  );
}
