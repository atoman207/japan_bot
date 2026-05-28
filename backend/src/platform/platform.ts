export type PlatformId = 'crowdworks' | 'lancers' | 'coconala';

export interface PlatformTableMap {
  tasks: string;
  proposals: string;
  settings: string;
  block_list: string;
  seen_tasks: string;
}

const TABLE_MAP: Record<PlatformId, PlatformTableMap> = {
  crowdworks: {
    tasks: 'tasks',
    proposals: 'proposals',
    settings: 'settings',
    block_list: 'block_list',
    seen_tasks: 'seen_tasks',
  },
  lancers: {
    tasks: 'lancers_tasks',
    proposals: 'lancers_proposals',
    settings: 'lancers_settings',
    block_list: 'lancers_block_list',
    seen_tasks: 'lancers_seen_tasks',
  },
  coconala: {
    tasks: 'coconala_tasks',
    proposals: 'coconala_proposals',
    settings: 'coconala_settings',
    block_list: 'coconala_block_list',
    seen_tasks: 'coconala_seen_tasks',
  },
};

export const VALID_PLATFORMS = new Set<string>(['crowdworks', 'lancers', 'coconala']);

export function getTableMap(platform?: string): PlatformTableMap {
  const id = (platform ?? 'crowdworks') as PlatformId;
  return TABLE_MAP[id] ?? TABLE_MAP.crowdworks;
}

export function parsePlatform(raw?: string): PlatformId {
  if (raw && VALID_PLATFORMS.has(raw)) return raw as PlatformId;
  return 'crowdworks';
}
