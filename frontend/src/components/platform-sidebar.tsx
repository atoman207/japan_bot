'use client';

import Image from 'next/image';
import { cn } from '@/lib/utils';
import { PLATFORMS, type PlatformId } from '@/lib/platforms';
import { usePlatform } from '@/lib/platform-context';

export function PlatformSidebar() {
  const { platformId, setPlatformId } = usePlatform();

  return (
    <aside className="flex w-16 shrink-0 flex-col items-center gap-1 border-r border-border bg-background py-3">
      {PLATFORMS.map((p) => {
        const isActive = p.id === platformId;
        return (
          <button
            key={p.id}
            type="button"
            onClick={() => setPlatformId(p.id)}
            title={p.label}
            className={cn(
              'group relative flex h-12 w-12 items-center justify-center rounded-xl transition-all',
              isActive
                ? 'bg-primary/10 ring-2 ring-primary shadow-sm'
                : 'hover:bg-muted',
            )}
          >
            {p.logo.endsWith('.svg') ? (
              <img
                src={p.logo}
                alt={p.label}
                className="h-8 w-8 rounded-md object-contain"
              />
            ) : (
              <Image
                src={p.logo}
                alt={p.label}
                width={32}
                height={32}
                className="h-8 w-8 rounded-md object-contain"
              />
            )}
            {isActive && (
              <span
                className="absolute -left-px top-2 bottom-2 w-0.5 rounded-r"
                style={{ backgroundColor: p.color }}
              />
            )}
          </button>
        );
      })}
    </aside>
  );
}
