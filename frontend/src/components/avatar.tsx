import { useState } from 'react';
import { cn } from '@/lib/utils';

/**
 * Avatar that always renders *something*. Order of preference:
 *   1. Real image URL (skipping CrowdWorks' `data:` placeholder and any
 *      broken/empty src). Protocol-relative `//host/...` URLs are upgraded
 *      to https so the browser actually loads them.
 *   2. Colored circle with the client name's first character.
 *
 * If the <img> ever errors at runtime (404, hotlink block, etc.) we
 * transparently fall back to the initials circle.
 */
export function Avatar({
  name,
  src,
  size = 28,
  className,
}: {
  name?: string | null;
  src?: string | null;
  size?: number;
  className?: string;
}) {
  const dimension = { width: size, height: size, fontSize: Math.round(size * 0.42) };
  const [failed, setFailed] = useState(false);

  const resolved = resolveSrc(src);

  if (resolved && !failed) {
    return (
      <img
        src={resolved}
        alt={name ?? 'avatar'}
        style={dimension}
        className={cn('rounded-full object-cover ring-1 ring-border bg-muted', className)}
        loading="lazy"
        referrerPolicy="no-referrer"
        onError={() => setFailed(true)}
      />
    );
  }

  const trimmed = (name ?? '').trim();
  const initial = trimmed ? firstGrapheme(trimmed) : '?';
  const bg = colorFor(trimmed);

  return (
    <span
      style={{ ...dimension, backgroundColor: bg }}
      className={cn(
        'inline-flex select-none items-center justify-center rounded-full font-semibold text-white',
        className,
      )}
      aria-label={name ?? 'avatar'}
      title={name ?? undefined}
    >
      {initial}
    </span>
  );
}

function firstGrapheme(s: string): string {
  // Handles surrogate pairs (e.g. emoji); falls back to first char.
  try {
    const segmenter = new Intl.Segmenter('ja', { granularity: 'grapheme' });
    const it = segmenter.segment(s)[Symbol.iterator]().next();
    return it.value?.segment?.toUpperCase() ?? s[0]!.toUpperCase();
  } catch {
    return s[0]!.toUpperCase();
  }
}

/** Deterministic muted-saturation hue from a string — stable per client. */
function colorFor(s: string): string {
  let hash = 0;
  for (let i = 0; i < s.length; i++) hash = (hash * 31 + s.charCodeAt(i)) >>> 0;
  const hue = hash % 360;
  return `hsl(${hue} 55% 48%)`;
}

/**
 * Normalize the raw src value coming from the API:
 *   - Drop empty / non-string / `data:` placeholder URIs
 *   - Upgrade protocol-relative `//host/path` to `https://host/path`
 *   - Upgrade root-relative `/path` to a crowdworks.jp absolute URL
 *   - Keep absolute http(s) URLs as-is
 *
 * Anything else returns undefined so the initials fallback renders instead
 * of a broken image icon.
 */
function resolveSrc(raw?: string | null): string | undefined {
  if (!raw) return undefined;
  const s = raw.trim();
  if (!s) return undefined;
  if (s.startsWith('data:')) return undefined;
  if (s.startsWith('//')) return `https:${s}`;
  if (s.startsWith('/')) return `https://crowdworks.jp${s}`;
  if (/^https?:\/\//i.test(s)) return s;
  return undefined;
}
