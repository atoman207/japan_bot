'use client';

import { useCallback, useEffect, useState } from 'react';
import { ShieldOff } from 'lucide-react';
import { cn, CATEGORIES, type CategorySlug } from '@/lib/utils';
import { api } from '@/lib/api';
import { BlockListModal } from '@/components/block-list-modal';
import { usePlatform } from '@/lib/platform-context';
import { type PlatformId } from '@/lib/platforms';

export function CategoryTabs({
  active,
  onChange,
  onBlockListChange,
}: {
  active: string;
  onChange: (slug: string) => void;
  onBlockListChange?: () => void;
}) {
  const { platformId, platform } = usePlatform();
  const [blockOpen, setBlockOpen] = useState(false);
  const [blockCount, setBlockCount] = useState<number | null>(null);

  const refreshCount = useCallback(async () => {
    try {
      const rows = await api.blockList(platformId);
      setBlockCount(rows.length);
    } catch {
      /* leave count as-is on transient errors */
    }
  }, [platformId]);

  useEffect(() => { void refreshCount(); }, [refreshCount]);

  const tabs = platformId === 'crowdworks'
    ? CATEGORIES
    : platform.tabs;

  return (
    <>
      <div className="border-b border-border bg-background">
        <div className="mx-auto w-full max-w-[1920px] px-6">
          <nav className="-mb-px flex items-center gap-1">
            {tabs.map((c) => {
              const slug = c.slug;
              if (slug === 'blocklist') return null;
              const isActive = slug === active;
              return (
                <button
                  key={slug}
                  type="button"
                  onClick={() => onChange(slug)}
                  className={cn(
                    'relative px-4 py-3 text-sm font-medium transition-colors',
                    isActive ? 'text-primary' : 'text-mutedfg hover:text-foreground',
                  )}
                >
                  {c.label}
                  {isActive && (
                    <span className="absolute inset-x-2 -bottom-px h-0.5 rounded-t bg-primary" />
                  )}
                </button>
              );
            })}

            <span className="mx-2 hidden h-5 w-px bg-border sm:inline-block" aria-hidden />

            <button
              type="button"
              onClick={() => setBlockOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-sm font-medium text-mutedfg hover:bg-muted hover:text-foreground"
              title="Open the blacklist — view, add, and remove blocked client names"
            >
              <ShieldOff className="h-3.5 w-3.5" />
              <span>Blacklist</span>
              {blockCount != null && blockCount > 0 && (
                <span className="ml-0.5 inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-danger/15 px-1.5 text-[10px] font-semibold text-danger">
                  {blockCount}
                </span>
              )}
            </button>
          </nav>
        </div>
      </div>

      <BlockListModal
        open={blockOpen}
        onClose={() => setBlockOpen(false)}
        onChange={() => { void refreshCount(); onBlockListChange?.(); }}
        platform={platformId}
      />
    </>
  );
}
