export interface LancersCategoryDef {
  slug: 'system' | 'web';
  label: string;
  url: string;
  cronSecond: number;
}

export const LANCERS_CATEGORIES: LancersCategoryDef[] = [
  {
    slug: 'system',
    label: 'System',
    url: 'https://www.lancers.jp/work/search?type%5B%5D=project&open=1&show_description=1&work_rank%5B%5D=3&work_rank%5B%5D=2&work_rank%5B%5D=1&work_rank%5B%5D=0&budget_from=100000&budget_to=&keyword=&not=',
    cronSecond: 5,
  },
  {
    slug: 'web',
    label: 'Web',
    url: 'https://www.lancers.jp/work/search/web?type%5B%5D=project&open=1&show_description=1&work_rank%5B%5D=3&work_rank%5B%5D=2&work_rank%5B%5D=0&budget_from=50000&budget_to=&keyword=&not=',
    cronSecond: 17,
  },
];

export function findLancersCategory(slug: string): LancersCategoryDef | undefined {
  return LANCERS_CATEGORIES.find((c) => c.slug === slug);
}
