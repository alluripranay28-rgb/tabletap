import type { Metadata } from 'next';
import { flag, section, text, type PublishedSite, type SiteLegalPage } from './website';

/** Public marketing host, independent of the guest or staff application URL. */
export const WEBSITE_ORIGIN = 'https://mytabletap.tech';
export const PRIVATE_CRAWL_PATHS = [
  '/api/', '/t/', '/r/', '/login', '/reset', '/account', '/admin', '/offline',
  '/attendance', '/cashier', '/closing', '/diary', '/inventory', '/kitchen',
  '/manager', '/menu', '/offers', '/owner', '/reports', '/settings', '/staff', '/support', '/waiter',
];

export function canIndexPublication(site: PublishedSite | null): boolean {
  return Boolean(site && text(section(site, 'homepage'), 'headline').trim() &&
    !flag(section(site, 'controls'), 'maintenance_mode') && flag(section(site, 'seo'), 'index'));
}

export function legalPath(slug: string): string {
  return '/legal/' + encodeURIComponent(slug);
}

export function publicPageMetadata(site: PublishedSite | null, legal?: SiteLegalPage, missing = false): Metadata {
  const seo = section(site, 'seo');
  const general = section(site, 'general');
  const home = section(site, 'homepage');
  const name = text(general, 'site_name').trim() || 'TableTap';
  const title = missing ? 'Not found' : legal ? legal.title : text(seo, 'title').trim() || name;
  const description = legal
    ? legal.body.replace(/(^|\n)#+\s*/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 160)
    : text(seo, 'description').trim() || text(general, 'tagline').trim() || text(home, 'subhead').trim() ||
      'Restaurant operations: QR ordering, kitchen, service, billing and payments.';
  const index = !missing && canIndexPublication(site);
  const canonical = WEBSITE_ORIGIN + (legal ? legalPath(legal.slug) : '/');
  return {
    title,
    description: description || undefined,
    robots: { index, follow: index },
    ...(missing ? {} : {
      metadataBase: new URL(WEBSITE_ORIGIN),
      alternates: { canonical },
      openGraph: { title, description, url: canonical, siteName: name, type: 'website' },
      twitter: { card: 'summary_large_image', title, description },
    }),
  };
}
