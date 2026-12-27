import type { MetadataRoute } from 'next';
import { getPublishedSite } from '@/lib/website';
import { canIndexPublication, PRIVATE_CRAWL_PATHS, WEBSITE_ORIGIN } from '@/lib/website-seo';

export const dynamic = 'force-dynamic';

export default async function robots(): Promise<MetadataRoute.Robots> {
  const site = await getPublishedSite();
  return {
    // Let crawlers see the homepage's noindex directive when the owner
    // switches indexing off. Private routes never appear in the sitemap.
    rules: { userAgent: '*', allow: '/', disallow: PRIVATE_CRAWL_PATHS },
    ...(canIndexPublication(site) ? { sitemap: WEBSITE_ORIGIN + '/sitemap.xml' } : {}),
  };
}
