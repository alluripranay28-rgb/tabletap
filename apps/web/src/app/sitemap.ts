import type { MetadataRoute } from 'next';
import { getPublishedSite } from '@/lib/website';
import { canIndexPublication, legalPath, WEBSITE_ORIGIN } from '@/lib/website-seo';

export const dynamic = 'force-dynamic';

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const site = await getPublishedSite();
  if (!site || !canIndexPublication(site)) return [];
  return [
    { url: WEBSITE_ORIGIN + '/', lastModified: site.published_at },
    ...site.legal_pages.map(page => ({
      url: WEBSITE_ORIGIN + legalPath(page.slug), lastModified: site.published_at,
    })),
  ];
}
