export type PlatformId = 'crowdworks' | 'lancers' | 'coconala';

export interface PlatformDef {
  id: PlatformId;
  label: string;
  shortLabel: string;
  logo: string;
  color: string;
  /** Supabase table prefix: '' for CrowdWorks (original tables), 'lancers_' / 'coconala_' for others. */
  tablePrefix: string;
  /** Sub-tabs within this platform. */
  tabs: readonly SubTab[];
}

export interface SubTab {
  slug: string;
  label: string;
}

const CW_TABS = [
  { slug: 'system',   label: 'System' },
  { slug: 'ai',       label: 'AI' },
  { slug: 'homepage', label: 'Homepage' },
  { slug: 'ec',       label: 'EC' },
  { slug: 'mobile',   label: 'Mobile' },
  { slug: 'blocklist', label: 'Blocklist' },
] as const;

const LANCERS_TABS = [
  { slug: 'system',    label: 'System' },
  { slug: 'web',       label: 'Web' },
  { slug: 'blocklist', label: 'Blocklist' },
] as const;

const COCONALA_TABS = [
  { slug: 'system',    label: 'System' },
  { slug: 'web',       label: 'Web' },
  { slug: 'ai',        label: 'AI' },
  { slug: 'blocklist', label: 'Blocklist' },
] as const;

export const PLATFORMS: readonly PlatformDef[] = [
  {
    id: 'lancers',
    label: 'Lancers',
    shortLabel: 'Lancers',
    logo: '/logo-lancers.svg',
    color: '#0e83cd',
    tablePrefix: 'lancers_',
    tabs: LANCERS_TABS,
  },
  {
    id: 'coconala',
    label: 'Coconala',
    shortLabel: 'Coconala',
    logo: '/logo-coconala.svg',
    color: '#f56c6c',
    tablePrefix: 'coconala_',
    tabs: COCONALA_TABS,
  },
  {
    id: 'crowdworks',
    label: 'CrowdWorks',
    shortLabel: 'CrowdWorks',
    logo: '/logo.png',
    color: '#0097ff',
    tablePrefix: '',
    tabs: CW_TABS,
  },
] as const;

export function getPlatform(id: PlatformId): PlatformDef {
  return PLATFORMS.find((p) => p.id === id)!;
}
