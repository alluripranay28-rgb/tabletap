import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { getPublishedSite, section, text } from '@/lib/website';
import { publicPageMetadata } from '@/lib/website-seo';

export const dynamic = 'force-dynamic';

type Params = { params: Promise<{ slug: string }> };

async function findPage(slug: string) {
  const site = await getPublishedSite();
  return { site, page: site?.legal_pages.find((p) => p.slug === slug) ?? null };
}

export async function generateMetadata({ params }: Params): Promise<Metadata> {
  const { site, page } = await findPage((await params).slug);
  return publicPageMetadata(site, page ?? undefined, !page);
}

/**
 * A policy page. The body is written as plain paragraphs and rendered as
 * plain paragraphs — never injected as HTML. The database refuses to
 * store a script tag, but the reason this is safe is that nothing here
 * ever asks a browser to run what was typed into an admin screen.
 */
export default async function LegalPage({ params }: Params) {
  const { site, page } = await findPage((await params).slug);
  if (!page) notFound();

  const name = text(section(site, 'general'), 'site_name') || 'TableTap';
  const paragraphs = page.body.split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean);

  return (
    <main className="mx-auto max-w-3xl px-5 py-16">
      <Link href="/" className="text-sm text-ink-500 hover:underline">← {name}</Link>

      <h1 className="mt-6 text-3xl font-bold tracking-tight text-ink-900">{page.title}</h1>
      {page.effective_from && (
        <p className="mt-2 text-sm text-ink-500">
          In force from {new Date(page.effective_from).toLocaleDateString('en-IN', {
            day: 'numeric', month: 'long', year: 'numeric',
          })}
        </p>
      )}

      <div className="mt-8 space-y-4 leading-relaxed text-ink-700">
        {paragraphs.map((p, i) => (
          <p key={i} className={p.startsWith('# ') ? 'pt-4 text-lg font-semibold text-ink-900' : undefined}>
            {p.startsWith('# ') ? p.slice(2) : p}
          </p>
        ))}
      </div>
    </main>
  );
}
