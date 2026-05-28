'use client';

import { useEffect, useRef, useState } from 'react';
import { AlertTriangle, ExternalLink } from 'lucide-react';
import { api, type HealthResponse } from '@/lib/api';

const SUPABASE_PROJECT_REF = process.env.NEXT_PUBLIC_SUPABASE_PROJECT_REF ?? 'afgfnjsjioslqyonihrs';
const SQL_EDITOR_URL = `https://supabase.com/dashboard/project/${SUPABASE_PROJECT_REF}/sql/new`;

/**
 * Polls /api/health. When the backend looks degraded or unreachable, the
 * interval drops to 4 s so the user sees recovery quickly after a restart;
 * once healthy it backs off to 30 s.
 */
export function SetupBanner() {
  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [unreachable, setUnreachable] = useState<string | null>(null);
  const cancelled = useRef(false);

  useEffect(() => {
    cancelled.current = false;
    let timer: ReturnType<typeof setTimeout> | null = null;

    async function tick() {
      try {
        const h = await api.health();
        if (cancelled.current) return;
        setHealth(h);
        setUnreachable(null);
        timer = setTimeout(tick, h.status === 'ok' ? 30_000 : 4_000);
      } catch (err) {
        if (cancelled.current) return;
        setUnreachable((err as Error).message);
        setHealth(null);
        timer = setTimeout(tick, 4_000);
      }
    }
    void tick();

    return () => {
      cancelled.current = true;
      if (timer) clearTimeout(timer);
    };
  }, []);

  if (unreachable) {
    return (
      <Banner tone="danger">
        <strong>Backend unreachable.</strong>{' '}
        Make sure <code className="font-mono text-[12px]">cd backend &amp;&amp; npm run start:dev</code> is running on port 4000.
        <span className="text-mutedfg/80"> ({unreachable})</span>
      </Banner>
    );
  }

  if (health && health.status !== 'ok') {
    const schemaMissing = /schema cache|public\.tasks/i.test(health.supabase?.error ?? '');
    return (
      <Banner tone="warn">
        {schemaMissing ? (
          <>
            <strong>Supabase schema not applied.</strong> Open the{' '}
            <a className="font-medium text-primary underline" href={SQL_EDITOR_URL} target="_blank" rel="noreferrer">
              SQL editor <ExternalLink className="inline h-3 w-3 -translate-y-0.5" />
            </a>{' '}
            and run <code className="font-mono text-[12px]">supabase/schema.sql</code>. Until then, the task list will be empty.
          </>
        ) : (
          <>
            <strong>Backend degraded.</strong>{' '}
            <span className="text-mutedfg/80">{health.supabase?.error ?? 'unknown error'}</span>
          </>
        )}
      </Banner>
    );
  }

  return null;
}

function Banner({ tone, children }: { tone: 'warn' | 'danger'; children: React.ReactNode }) {
  const cls =
    tone === 'danger'
      ? 'border-danger/40 bg-danger/10 text-danger'
      : 'border-warn/50 bg-warn/10 text-amber-900';
  return (
    <div className={`border-b ${cls}`}>
      <div className="mx-auto flex w-full max-w-[1920px] items-start gap-3 px-6 py-2 text-sm">
        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
        <p>{children}</p>
      </div>
    </div>
  );
}
