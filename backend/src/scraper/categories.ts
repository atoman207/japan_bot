// CrowdWorks job category mapping used by the dashboard tab bar.
// `categoryId` is the numeric id used in the listing URL.
// Category IDs verified against the user-provided URLs (2026-05).
//
// `cronSecond` is the second-of-minute the backend kicks off this category's
// scrape. Staggered 12s apart so the five categories run in series within
// a 60-second window and never overlap (see scraper.service.ts).

export interface CategoryDef {
  slug: 'system' | 'ai' | 'homepage' | 'ec' | 'mobile';
  label: string;
  categoryId: number;
  cronSecond: number;
}

export const CATEGORIES: CategoryDef[] = [
  { slug: 'system',   label: 'System',   categoryId: 226, cronSecond:  0 },
  { slug: 'ai',       label: 'AI',       categoryId: 311, cronSecond: 12 },
  { slug: 'homepage', label: 'Homepage', categoryId: 230, cronSecond: 24 },
  { slug: 'ec',       label: 'EC',       categoryId: 235, cronSecond: 36 },
  { slug: 'mobile',   label: 'Mobile',   categoryId: 242, cronSecond: 48 },
];

export function findCategory(slug: string): CategoryDef | undefined {
  return CATEGORIES.find((c) => c.slug === slug);
}

export function categoryUrl(c: CategoryDef): string {
  return (
    `https://crowdworks.jp/public/jobs/search?category_id=${c.categoryId}` +
    `&hide_expired=true&order=new&payment_type=hourly%2Cfixed_price`
  );
}
