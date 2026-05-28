'use client';

import Image from 'next/image';
import { useCallback, useEffect, useRef, useState } from 'react';
import { RefreshCcw } from 'lucide-react';
import { api } from '@/lib/api';
import { Avatar } from '@/components/avatar';
import { usePlatform } from '@/lib/platform-context';

interface MeState {
  loggedIn: boolean;
  name: string | null;
  avatarUrl: string | null;
  loading: boolean;
  error?: string;
}

export function Header() {
  const { platformId, platform } = usePlatform();

  const [me, setMe] = useState<MeState>({
    loggedIn: false,
    name: null,
    avatarUrl: null,
    loading: true,
  });
  const [refreshing, setRefreshing] = useState(false);
  const cancelledRef = useRef(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const load = useCallback(async (opts: { force?: boolean } = {}) => {
    let nextDelay = 5 * 60_000;
    if (opts.force) setRefreshing(true);
    try {
      const r = await api.platformMe(platformId, { force: opts.force });
      if (cancelledRef.current) return;
      setMe({ ...r, loading: false });
      if (!r.loggedIn) nextDelay = 30_000;
    } catch (err) {
      if (cancelledRef.current) return;
      setMe({
        loggedIn: false,
        name: null,
        avatarUrl: null,
        loading: false,
        error: (err as Error).message,
      });
      nextDelay = 5_000;
    } finally {
      if (opts.force) setRefreshing(false);
      if (!cancelledRef.current) {
        if (timerRef.current) clearTimeout(timerRef.current);
        timerRef.current = setTimeout(() => void load(), nextDelay);
      }
    }
  }, [platformId]);

  useEffect(() => {
    cancelledRef.current = false;
    setMe({ loggedIn: false, name: null, avatarUrl: null, loading: true });
    void load();
    return () => {
      cancelledRef.current = true;
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, [load]);

  const displayName =
    me.loggedIn && me.name ? me.name :
    me.loggedIn ? `${platform.label} user` :
    me.loading ? '…' :
    'Not signed in';

  return (
    <header className="z-30 border-b border-border bg-background/95 backdrop-blur">
      <div className="mx-auto flex h-14 w-full max-w-[1920px] items-center justify-between px-6">
        <div className="flex items-center">
          {platform.logo.endsWith('.svg') ? (
            <img
              src={platform.logo}
              alt={platform.label}
              className="h-10 w-auto"
            />
          ) : (
            <Image
              src={platform.logo}
              alt={platform.label}
              width={320}
              height={120}
              className="h-10 w-auto"
              priority
            />
          )}
        </div>

        <div className="flex items-center gap-2 text-sm" title={me.error ?? undefined}>
          <span
            className={
              'hidden truncate sm:inline ' +
              (me.loggedIn ? 'text-foreground' : 'text-mutedfg')
            }
            style={{ maxWidth: '14rem' }}
          >
            {displayName}
          </span>
          <button
            type="button"
            onClick={() => void load({ force: true })}
            disabled={refreshing}
            className="rounded-md p-1.5 text-mutedfg hover:bg-muted hover:text-foreground disabled:opacity-50"
            aria-label={`Refresh ${platform.label} session status`}
            title={
              me.loggedIn
                ? `Refresh ${platform.label} session status`
                : `Refresh after signing in to ${platform.label}`
            }
          >
            <RefreshCcw className={'h-3.5 w-3.5 ' + (refreshing ? 'animate-spin' : '')} />
          </button>
          <Avatar name={me.name} src={me.avatarUrl} size={32} />
        </div>
      </div>
    </header>
  );
}
