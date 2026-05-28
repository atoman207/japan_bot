export interface CoconalaCategoryDef {
  slug: 'system' | 'web' | 'ai';
  label: string;
  url: string;
  cronSecond: number;
}

export const COCONALA_CATEGORIES: CoconalaCategoryDef[] = [
  {
    slug: 'system',
    label: 'System',
    url: 'https://coconala.com/requests/categories/11?recruiting=true',
    cronSecond: 29,
  },
  {
    slug: 'web',
    label: 'Web',
    url: 'https://coconala.com/requests/categories/22?recruiting=true',
    cronSecond: 41,
  },
  {
    slug: 'ai',
    label: 'AI',
    url: 'https://coconala.com/requests/categories/28?recruiting=true',
    cronSecond: 53,
  },
];

export function findCoconalaCategory(slug: string): CoconalaCategoryDef | undefined {
  return COCONALA_CATEGORIES.find((c) => c.slug === slug);
}
