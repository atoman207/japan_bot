import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

export function formatDate(value?: string | null): string {
  if (!value) return '—';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return value;
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}/${m}/${day}`;
}

/**
 * Like formatDate but includes the wall-clock time (HH:MM). Used to show
 * exactly when a bid was sent — operators want minute resolution, not just
 * the date.
 */
export function formatDateTime(value?: string | null): string {
  if (!value) return '—';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return value;
  const y = d.getFullYear();
  const mo = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${y}/${mo}/${day} ${hh}:${mm}`;
}

export function formatYen(value?: number | null): string {
  if (value == null || Number.isNaN(value)) return '—';
  return `¥${value.toLocaleString('ja-JP')}`;
}

export const CATEGORIES = [
  { slug: 'system',   label: 'System'   },
  { slug: 'ai',       label: 'AI'       },
  { slug: 'homepage', label: 'Homepage' },
  { slug: 'ec',       label: 'EC'       },
  { slug: 'mobile',   label: 'Mobile'   },
] as const;

export type CategorySlug = (typeof CATEGORIES)[number]['slug'];
