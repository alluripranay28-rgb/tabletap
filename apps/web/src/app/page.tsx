import type { Metadata } from 'next';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { ROLE_HOME } from '@tabletap/shared';
import { getStaffIdentity, isPlatformAdmin } from '@/lib/auth';
import {
  flag, getPublishedSite, list, rupees, section, text,
  type PublishedSite, type SiteDoc,
} from '@/lib/website';

export const dynamic = 'force-dynamic';

type NavLink = { label?: string; href?: string };
type FooterColumn = { heading?: string; links?: NavLink[] };

/**
 * The site's own title and description, and whether search engines are
 * invited at all. Indexing is off until somebody turns it on: an
 * unfinished page that has been indexed is hard to take back.
 */
export async function generateMetadata(): Promise<Metadata> {
  const site = await getPublishedSite();
  const seo = section(site, 'seo');
  const general = section(site, 'general');
  const name = text(general, 'site_name') || 'TableTap';
  return {
    title: text(seo, 'title') || name,
    description: text(seo, 'description') || text(general, 'tagline') || undefined,
    robots: flag(seo, 'index') ? undefined : { index: false, follow: false },
  };
}

export default async function HomePage() {
  const identity = await getStaffIdentity();
  if (identity) redirect(ROLE_HOME[identity.role]);

  // A platform administrator has no staff row, so the question above says
  // null for them and this page used to answer a signed-in administrator
  // with an invitation to sign in. Signing in sent them here, and here sent
  // them nowhere, so the account that runs the platform could not reach the
  // platform screen at all — it read as a login that silently failed.
  if (await isPlatformAdmin()) redirect('/admin');

  const site = await getPublishedSite();
  const controls = section(site, 'controls');

  // Maintenance is the one switch that outranks the rest of the page.
  if (flag(controls, 'maintenance_mode')) return <Maintenance site={site} />;

  // Nothing published yet. Rather than render a page of empty headings
  // that read like claims nobody made, say what this address is for.
  if (!site || !text(section(site, 'homepage'), 'headline')) return <NotWrittenYet />;

  return <Marketing site={site} />;
}

/* ------------------------------------------------------------------ */

function Marketing({ site }: { site: PublishedSite }) {
  const general = section(site, 'general');
  const home = section(site, 'homepage');
  const brand = section(site, 'branding');
  const header = section(site, 'header');
  const name = text(general, 'site_name') || 'TableTap';

  // The owner's colours, with the app's own as the floor. Inline custom
  // properties rather than classes, because these are chosen in a screen
  // and cannot be known when Tailwind compiles.
  const palette = {
    '--site-primary': text(brand, 'primary') || '#C2410C',
    '--site-accent': text(brand, 'accent') || '#F59E0B',
    '--site-bg': text(brand, 'background') || '#FFF7ED',
    '--site-ink': text(brand, 'ink') || '#292524',
  } as React.CSSProperties;

  return (
    <div style={palette} className="min-h-dvh" >
      <div style={{ background: 'var(--site-bg)', color: 'var(--site-ink)' }}>
        <SiteHeader name={name} links={list<NavLink>(header, 'links')} />

        <main>
          <Hero home={home} />
          {site.features.length > 0 && <Features site={site} home={home} />}
          {site.solutions.length > 0 && <Solutions site={site} />}
          {site.showcase.length > 0 && <Showcase site={site} />}
          {site.plans.length > 0 && <Pricing site={site} />}
          {site.testimonials.length > 0 && <Testimonials site={site} />}
          {site.faqs.length > 0 && <Faqs site={site} />}
        </main>

        <SiteFooter site={site} name={name} />
      </div>
    </div>
  );
}

function SiteHeader({ name, links }: { name: string; links: NavLink[] }) {
  return (
    <header className="sticky top-0 z-20 border-b border-black/5 backdrop-blur"
            style={{ background: 'color-mix(in oklab, var(--site-bg) 85%, transparent)' }}>
      <div className="mx-auto flex max-w-6xl items-center gap-4 px-5 py-3">
        <span className="text-lg font-bold tracking-tight">{name}</span>
        <nav className="ml-auto hidden items-center gap-5 text-sm sm:flex">
          {links.filter((l) => l.label && l.href).map((l) => (
            <a key={`${l.href}`} href={l.href} className="opacity-80 transition-opacity hover:opacity-100">
              {l.label}
            </a>
          ))}
        </nav>
        <Link
          href="/login"
          className="rounded-lg px-3 py-1.5 text-sm font-medium text-white transition-opacity hover:opacity-90 sm:ml-0 ml-auto"
          style={{ background: 'var(--site-primary)' }}
        >
          Staff sign in
        </Link>
      </div>
    </header>
  );
}

function Hero({ home }: { home: SiteDoc }) {
  const cta = text(home, 'cta_label');
  const ctaHref = text(home, 'cta_href');
  return (
    <section className="mx-auto max-w-6xl px-5 py-20 text-center sm:py-28">
      <h1 className="mx-auto max-w-3xl text-4xl font-bold leading-[1.1] tracking-tight sm:text-5xl">
        {text(home, 'headline')}
      </h1>
      {text(home, 'subhead') && (
        <p className="mx-auto mt-5 max-w-2xl text-lg opacity-75">{text(home, 'subhead')}</p>
      )}
      {cta && ctaHref && (
        <a
          href={ctaHref}
          className="mt-9 inline-flex rounded-xl px-6 py-3 text-base font-semibold text-white transition-opacity hover:opacity-90"
          style={{ background: 'var(--site-primary)' }}
        >
          {cta}
        </a>
      )}
      {text(home, 'cta_note') && (
        <p className="mt-3 text-sm opacity-60">{text(home, 'cta_note')}</p>
      )}
    </section>
  );
}

function Band({ id, title, blurb, children }: {
  id: string; title: string; blurb?: string; children: React.ReactNode;
}) {
  return (
    <section id={id} className="mx-auto max-w-6xl px-5 py-16">
      <h2 className="text-center text-2xl font-bold tracking-tight sm:text-3xl">{title}</h2>
      {blurb && <p className="mx-auto mt-3 max-w-2xl text-center opacity-70">{blurb}</p>}
      <div className="mt-10">{children}</div>
    </section>
  );
}

function Card({ children }: { children: React.ReactNode }) {
  return (
    <div className="rounded-2xl border border-black/5 bg-white/60 p-6 shadow-sm">{children}</div>
  );
}

function Features({ site, home }: { site: PublishedSite; home: SiteDoc }) {
  return (
    <Band id="features" title={text(home, 'features_title') || 'What it does'}
          blurb={text(home, 'features_blurb') || undefined}>
      <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
        {site.features.map((f) => (
          <Card key={f.id}>
            {f.icon && <div aria-hidden className="mb-3 text-2xl">{f.icon}</div>}
            <h3 className="font-semibold">{f.title}</h3>
            <p className="mt-2 text-sm leading-relaxed opacity-75">{f.body}</p>
          </Card>
        ))}
      </div>
    </Band>
  );
}

function Solutions({ site }: { site: PublishedSite }) {
  return (
    <Band id="solutions" title="Built for how you run the place">
      <div className="grid gap-5 sm:grid-cols-2">
        {site.solutions.map((s) => (
          <Card key={s.id}>
            {s.audience && (
              <span className="text-xs font-semibold uppercase tracking-wide"
                    style={{ color: 'var(--site-primary)' }}>{s.audience}</span>
            )}
            <h3 className="mt-1 font-semibold">{s.title}</h3>
            <p className="mt-2 text-sm leading-relaxed opacity-75">{s.summary}</p>
          </Card>
        ))}
      </div>
    </Band>
  );
}

function Showcase({ site }: { site: PublishedSite }) {
  return (
    <Band id="showcase" title="A look at it">
      <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
        {site.showcase.map((s) => (
          <Card key={s.id}>
            <h3 className="font-semibold">{s.title}</h3>
            {s.caption && <p className="mt-2 text-sm opacity-75">{s.caption}</p>}
          </Card>
        ))}
      </div>
    </Band>
  );
}

function Pricing({ site }: { site: PublishedSite }) {
  return (
    <Band id="pricing" title="Plans"
          blurb="Prices are per restaurant, per month. GST is charged on top.">
      <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
        {site.plans.map((p) => (
          <Card key={p.code}>
            <h3 className="font-semibold">{p.name}</h3>
            {p.tagline && <p className="mt-1 text-sm opacity-70">{p.tagline}</p>}
            <p className="mt-4 text-3xl font-bold">
              {rupees(p.price_monthly_paise)}
              <span className="text-base font-normal opacity-60"> / month</span>
            </p>
            {p.trial_days > 0 && (
              <p className="mt-1 text-sm opacity-70">{p.trial_days} days free to try</p>
            )}
            {p.features.length > 0 && (
              <ul className="mt-4 space-y-1.5 text-sm opacity-80">
                {p.features.map((f) => <li key={f}>{f}</li>)}
              </ul>
            )}
          </Card>
        ))}
      </div>
    </Band>
  );
}

function Testimonials({ site }: { site: PublishedSite }) {
  return (
    <Band id="testimonials" title="From restaurants using it">
      <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
        {site.testimonials.map((t) => (
          <Card key={t.id}>
            <blockquote className="text-sm leading-relaxed">“{t.quote}”</blockquote>
            <p className="mt-4 text-sm font-semibold">{t.author_name}</p>
            <p className="text-xs opacity-65">
              {[t.author_role, t.business_name].filter(Boolean).join(' · ')}
            </p>
          </Card>
        ))}
      </div>
    </Band>
  );
}

function Faqs({ site }: { site: PublishedSite }) {
  return (
    <Band id="faq" title="Questions people ask">
      <div className="mx-auto max-w-3xl divide-y divide-black/5 rounded-2xl border border-black/5 bg-white/60">
        {site.faqs.map((f) => (
          <details key={f.id} className="group p-5">
            <summary className="cursor-pointer list-none font-medium marker:hidden">
              {f.question}
            </summary>
            <p className="mt-3 text-sm leading-relaxed opacity-75">{f.answer}</p>
          </details>
        ))}
      </div>
    </Band>
  );
}

function SiteFooter({ site, name }: { site: PublishedSite; name: string }) {
  const footer = section(site, 'footer');
  const contact = section(site, 'contact');
  const social = section(site, 'social');
  const year = new Date(site.published_at).getFullYear();
  const hasContact = Boolean(
    text(contact, 'email') || text(contact, 'phone') || text(contact, 'address'));

  return (
    <footer className="border-t border-black/5 px-5 py-12">
      <div className="mx-auto grid max-w-6xl gap-8 sm:grid-cols-2 lg:grid-cols-4">
        <div>
          <p className="font-bold">{name}</p>
          {text(footer, 'note') && <p className="mt-2 text-sm opacity-70">{text(footer, 'note')}</p>}
        </div>

        {list<FooterColumn>(footer, 'columns').map((col) => (
          <div key={col.heading}>
            <p className="text-sm font-semibold">{col.heading}</p>
            <ul className="mt-2 space-y-1.5 text-sm opacity-75">
              {(col.links ?? []).filter((l) => l.label && l.href).map((l) => (
                <li key={l.href}><a href={l.href} className="hover:underline">{l.label}</a></li>
              ))}
            </ul>
          </div>
        ))}

        <div>
          {/* A "Contact" heading with nothing under it is worse than no
              heading: it reads as a way to reach somebody that has been
              left blank. Shown only when there is something to show. */}
          {hasContact && (
            <>
              <p className="text-sm font-semibold">Contact</p>
              <ul className="mt-2 space-y-1.5 text-sm opacity-75">
                {text(contact, 'email') && (
                  <li><a href={`mailto:${text(contact, 'email')}`} className="hover:underline">{text(contact, 'email')}</a></li>
                )}
                {text(contact, 'phone') && (
                  <li><a href={`tel:${text(contact, 'phone')}`} className="hover:underline">{text(contact, 'phone')}</a></li>
                )}
                {text(contact, 'address') && <li>{text(contact, 'address')}</li>}
              </ul>
            </>
          )}

          {list<NavLink>(social, 'links').filter((l) => l.label && l.href).length > 0 && (
            <ul className="mt-4 flex flex-wrap gap-3 text-sm opacity-75">
              {list<NavLink>(social, 'links').filter((l) => l.label && l.href).map((l) => (
                <li key={l.href}>
                  <a href={l.href} rel="noopener noreferrer nofollow" target="_blank"
                     className="hover:underline">{l.label}</a>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>

      <div className="mx-auto mt-10 flex max-w-6xl flex-wrap items-center gap-x-5 gap-y-2 border-t border-black/5 pt-6 text-sm opacity-65">
        <span>© {year} {name}</span>
        {site.legal_pages.map((p) => (
          <Link key={p.slug} href={`/legal/${p.slug}`} className="hover:underline">{p.title}</Link>
        ))}
      </div>
    </footer>
  );
}

/* ------------------------------------------------------------------ */

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <main className="mx-auto flex min-h-dvh max-w-xl flex-col justify-center px-6 py-16">
      {children}
    </main>
  );
}

function Maintenance({ site }: { site: PublishedSite | null }) {
  const controls = section(site, 'controls');
  return (
    <Shell>
      <h1 className="text-2xl font-semibold tracking-tight text-ink-900">
        {text(section(site, 'general'), 'site_name') || 'TableTap'}
      </h1>
      <p className="mt-2 text-ink-600">
        {text(controls, 'maintenance_message') ||
          'The site is being worked on just now. It will be back shortly.'}
      </p>
      <Link href="/login" className="mt-8 inline-flex w-fit rounded-lg bg-ink-900 px-4 py-2 text-sm font-medium text-ink-50 transition hover:bg-ink-700">
        Staff sign in
      </Link>
    </Shell>
  );
}

function NotWrittenYet() {
  return (
    <Shell>
      <h1 className="text-2xl font-semibold tracking-tight text-ink-900">TableTap</h1>
      <p className="mt-2 text-ink-600">
        Restaurant operations from the table to the kitchen to the till.
      </p>

      <div className="mt-8 space-y-3 text-sm text-ink-600">
        <p>
          <strong className="font-medium text-ink-800">Guests</strong> do not come here. They scan the QR
          code on their table, which opens <code className="rounded bg-ink-100 px-1 py-0.5 font-mono text-xs">/t/&lt;code&gt;</code> —
          no app to install and no account to create.
        </p>
        <p>
          <strong className="font-medium text-ink-800">Staff</strong> sign in and land on the dashboard for
          their role.
        </p>
      </div>

      <Link
        href="/login"
        className="mt-8 inline-flex w-fit rounded-lg bg-ink-900 px-4 py-2 text-sm font-medium text-ink-50 transition hover:bg-ink-700"
      >
        Staff sign in
      </Link>
    </Shell>
  );
}
