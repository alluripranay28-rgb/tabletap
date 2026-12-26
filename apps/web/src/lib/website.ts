import { cache } from 'react';
import { createClient } from '@/lib/supabase/server';

/**
 * What the public pages are allowed to know about the site.
 *
 * Everything here comes out of one row — the current publication — so a
 * page cannot accidentally read a draft: there is nothing else it has the
 * right to read. The shape is loose on purpose. These sections gain and
 * lose fields as the site is written, and a type that has to be migrated
 * alongside every copy change is a type nobody updates.
 */
export type SiteDoc = Record<string, unknown>;

export type SiteFeature = { id: string; icon: string | null; title: string; body: string; category: string | null ; media_url: string | null; media_alt: string | null };
export type SiteSolution = { id: string; slug: string; title: string; summary: string; body: string; audience: string | null; media_url: string | null; media_alt: string | null };
export type SiteTestimonial = { id: string; quote: string; author_name: string; author_role: string | null; business_name: string | null; media_url: string | null; media_alt: string | null };
export type SiteFaq = { id: string; question: string; answer: string; category: string | null };
export type SiteLegalPage = { id: string; slug: string; title: string; body: string; effective_from: string | null };
export type SiteShowcase = { id: string; title: string; caption: string; kind: string; media_url: string | null; media_alt: string | null };
export type SitePlan = {
  code: string; name: string; description: string | null; tagline: string | null;
  price_monthly_paise: number | null; price_annual_paise: number | null;
  gst_rate_bp: number; trial_days: number; features: string[];
};

export type PublishedSite = {
  version_no: number;
  published_at: string;
  documents: Record<string, SiteDoc>;
  features: SiteFeature[];
  solutions: SiteSolution[];
  testimonials: SiteTestimonial[];
  faqs: SiteFaq[];
  legal_pages: SiteLegalPage[];
  showcase: SiteShowcase[];
  plans: SitePlan[];
};

/**
 * The live site, or null when nothing has been published yet.
 *
 * Null is a real answer, not a failure: a platform that has not written
 * its website yet should say so plainly rather than show half a page of
 * placeholder headings that read like a real claim.
 */
// Deduplicate generateMetadata + render within this request only. Publication
// and maintenance changes are still read on every new request.
export const getPublishedSite = cache(async (): Promise<PublishedSite | null> => {
  const supabase = await createClient();
  const { data } = await supabase
    .from('website_publications')
    .select('version_no, published_at, snapshot')
    .eq('is_current', true)
    .maybeSingle();

  if (!data) return null;
  const snap = (data.snapshot ?? {}) as Partial<PublishedSite>;
  return {
    version_no: data.version_no,
    published_at: data.published_at,
    documents: snap.documents ?? {},
    features: snap.features ?? [],
    solutions: snap.solutions ?? [],
    testimonials: snap.testimonials ?? [],
    faqs: snap.faqs ?? [],
    legal_pages: snap.legal_pages ?? [],
    showcase: snap.showcase ?? [],
    plans: snap.plans ?? [],
  };
});

/** One section's fields, or an empty object when it was never filled in. */
export function section(site: PublishedSite | null, key: string): SiteDoc {
  return site?.documents?.[key] ?? {};
}

/** A string field, or '' — so a page never prints "undefined" at a visitor. */
export function text(doc: SiteDoc, key: string): string {
  const v = doc[key];
  return typeof v === 'string' ? v : '';
}

export function flag(doc: SiteDoc, key: string): boolean {
  return doc[key] === true;
}

export function list<T>(doc: SiteDoc, key: string): T[] {
  const v = doc[key];
  return Array.isArray(v) ? (v as T[]) : [];
}

/** Rupees from paise, written the way an Indian price is written. */
export function rupees(paise: number | null): string {
  if (paise === null || paise === undefined) return '';
  return `₹${(paise / 100).toLocaleString('en-IN', { maximumFractionDigits: 0 })}`;
}
