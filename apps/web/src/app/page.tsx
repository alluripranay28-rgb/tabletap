import type { Metadata } from 'next';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { ROLE_HOME } from '@tabletap/shared';
import { getStaffIdentity, isPlatformAdmin } from '@/lib/auth';
import { Reveal } from './reveal';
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

  // The owner's switch. A visitor who asks their device for less motion is
  // honoured separately, inside Reveal, because that is their call and not
  // the owner's to overrule.
  const motion = section(site, 'animations');
  const animate = motion.enabled !== false;

  return (
    <div style={palette} className="min-h-dvh">
      <div style={{ background: 'var(--site-bg)', color: 'var(--site-ink)' }}>
        <SiteHeader name={name} links={list<NavLink>(header, 'links')} />

        <main>
          <Hero home={home} animate={animate} />
          {site.features.length > 0 && <Features site={site} home={home} animate={animate} />}
          {site.solutions.length > 0 && <Solutions site={site} animate={animate} />}
          {site.showcase.length > 0 && <Showcase site={site} animate={animate} />}
          {site.plans.length > 0 && <Pricing site={site} animate={animate} />}
          {site.testimonials.length > 0 && <Testimonials site={site} animate={animate} />}
          {site.faqs.length > 0 && <Faqs site={site} animate={animate} />}
        </main>

        <SiteFooter site={site} name={name} />
      </div>
    </div>
  );
}

function SiteHeader({ name, links }: { name: string; links: NavLink[] }) {
  const shown = links.filter((l) => l.label && l.href);
  return (
    <header className="sticky top-0 z-20 border-b border-black/5 backdrop-blur"
            style={{ background: 'color-mix(in oklab, var(--site-bg) 88%, transparent)' }}>
      <div className="mx-auto max-w-6xl px-4 sm:px-5">
        <div className="flex items-center gap-3 py-3">
          <a href="#top" className="text-lg font-bold tracking-tight">{name}</a>

          {/* Wide enough and the links sit on the bar. They used to be
              hidden below 640px, which left a phone with a header that
              offered only the staff login — the one thing a visitor to a
              marketing page is not looking for. */}
          <nav className="ml-auto hidden items-center gap-5 text-sm md:flex">
            {shown.map((l) => (
              <a key={l.href} href={l.href}
                 className="opacity-75 transition-opacity hover:opacity-100">{l.label}</a>
            ))}
          </nav>

          {/* Two tabs in one pill. Sign up is drawn but not live:
              registration is closed while restaurants are brought on by
              hand, and a button that looks ready and does nothing is worse
              than one that says so. It is a real <button disabled>, so a
              screen reader and a keyboard both get the same answer. */}
          <div className="ml-auto flex shrink-0 items-center rounded-xl border border-black/10 bg-white/70 p-1 md:ml-0">
            <Link
              href="/login"
              className="rounded-lg px-3 py-1.5 text-sm font-semibold text-white transition-opacity hover:opacity-90"
              style={{ background: 'var(--site-primary)' }}
            >
              Log in
            </Link>
            <button
              type="button"
              disabled
              title="Registration is not open yet — restaurants are set up with us directly."
              className="cursor-not-allowed rounded-lg px-3 py-1.5 text-sm font-medium opacity-40"
            >
              Sign up
            </button>
          </div>
        </div>

        {/* On a narrow screen they get a row of their own that scrolls,
            the same answer the staff header uses. No menu to open: five
            links do not need a door in front of them. */}
        {shown.length > 0 && (
          <nav className="-mx-4 flex gap-4 overflow-x-auto px-4 pb-2 text-sm md:hidden
                          [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
            {shown.map((l) => (
              <a key={l.href} href={l.href}
                 className="shrink-0 whitespace-nowrap opacity-75">{l.label}</a>
            ))}
          </nav>
        )}
      </div>
    </header>
  );
}

function Hero({ home, animate }: { home: SiteDoc; animate: boolean }) {
  const cta = text(home, 'cta_label');
  const ctaHref = text(home, 'cta_href');
  const art = text(home, 'hero_image');
  /* Centred while the picture is below the words; left-aligned once it
     moves beside them, because a centred paragraph next to a picture
     leaves a ragged edge down the middle of the page. */
  const side = art ? 'text-center lg:text-left' : 'text-center';
  return (
    <section id="top" className="mx-auto max-w-6xl px-5 py-14 sm:py-20 lg:py-24">
      <div className={art
        ? 'grid items-center gap-10 lg:grid-cols-[1.05fr_1fr] lg:gap-14'
        : ''}>
      <div className={side}>
      <Reveal enabled={animate}>
        <h1 className={`max-w-3xl text-[28px] font-bold leading-[1.15] tracking-tight
                       sm:text-4xl sm:leading-[1.1] lg:text-5xl ${art ? 'lg:mx-0 mx-auto' : 'mx-auto'}`}>
          {text(home, 'headline')}
        </h1>
      </Reveal>
      {text(home, 'subhead') && (
        <Reveal enabled={animate} delay={80}>
          <p className={`mt-4 max-w-2xl text-base opacity-75 sm:mt-5 sm:text-lg ${art ? 'lg:mx-0 mx-auto' : 'mx-auto'}`}>
            {text(home, 'subhead')}
          </p>
        </Reveal>
      )}
      {cta && ctaHref && (
        <Reveal enabled={animate} delay={160}>
          <a
            href={ctaHref}
            /* 48px tall, not 44: this is the one button on the page and a
               thumb finds it on the move. */
            className="mt-8 inline-flex min-h-12 items-center rounded-xl px-6 text-base font-semibold text-white transition-opacity hover:opacity-90"
            style={{ background: 'var(--site-primary)' }}
          >
            {cta}
          </a>
          {text(home, 'cta_note') && (
            <p className="mt-3 text-sm opacity-60">{text(home, 'cta_note')}</p>
          )}
        </Reveal>
      )}
      </div>
      {art && (
        <Reveal enabled={animate} delay={120}>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={art} alt="" aria-hidden="true" loading="eager" decoding="async"
               className="mx-auto w-full max-w-lg rounded-3xl lg:max-w-none" />
        </Reveal>
      )}
      </div>
    </section>
  );
}

function Band({ id, title, blurb, animate, children }: {
  id: string; title: string; blurb?: string; animate: boolean; children: React.ReactNode;
}) {
  return (
    /* scroll-mt so a link to #pricing does not land with the heading
       underneath the sticky header. */
    <section id={id} className="mx-auto max-w-6xl scroll-mt-24 px-5 py-12 sm:py-16">
      <Reveal enabled={animate}>
        <h2 className="text-center text-xl font-bold tracking-tight sm:text-2xl lg:text-3xl">{title}</h2>
        {blurb && <p className="mx-auto mt-3 max-w-2xl text-center text-sm opacity-70 sm:text-base">{blurb}</p>}
      </Reveal>
      <div className="mt-8 sm:mt-10">{children}</div>
    </section>
  );
}

/** One column at a phone's width, two on a tablet, three on a desktop. */
const GRID = 'grid gap-4 sm:grid-cols-2 sm:gap-5 lg:grid-cols-3';

function Card({ children, media, mediaAlt }: {
  children: React.ReactNode; media?: string | null; mediaAlt?: string | null;
}) {
  return (
    <div className="flex h-full flex-col overflow-hidden rounded-2xl border border-black/5 bg-white/60 shadow-sm">
      {media && (
        /* eslint-disable-next-line @next/next/no-img-element */
        <img src={media} alt={mediaAlt ?? ''} aria-hidden={mediaAlt ? undefined : true}
             loading="lazy" decoding="async" className="aspect-[10/7] w-full object-cover" />
      )}
      <div className="p-5 sm:p-6">{children}</div>
    </div>
  );
}

/**
 * The cards of a band, each a little after the one before it.
 *
 * Capped at the sixth: past that the delay is longer than the time it
 * takes to scroll to the card, so the last one in a long list would be
 * waiting to appear after it is already on screen.
 */
function Stagger({ animate, index, children }: {
  animate: boolean; index: number; children: React.ReactNode;
}) {
  return <Reveal enabled={animate} delay={Math.min(index, 5) * 70}>{children}</Reveal>;
}

function Features({ site, home, animate }: {
  site: PublishedSite; home: SiteDoc; animate: boolean;
}) {
  return (
    <Band id="features" animate={animate}
          title={text(home, 'features_title') || 'What it does'}
          blurb={text(home, 'features_blurb') || undefined}>
      <div className={GRID}>
        {site.features.map((f, i) => (
          <Stagger key={f.id} animate={animate} index={i}>
            <article className="flex h-full flex-col overflow-hidden rounded-2xl border border-black/5 bg-white/60 shadow-sm">
              {f.media_url ? (
                /* The drawing carries the meaning; the words below say it
                   again. Marked decorative so a screen reader is not read
                   the same thing twice.
                   eslint-disable-next-line @next/next/no-img-element */
                <img src={f.media_url} alt="" aria-hidden="true"
                     loading="lazy" decoding="async"
                     className="aspect-[10/7] w-full object-cover" />
              ) : f.icon ? (
                <div aria-hidden className="px-5 pt-5 text-2xl sm:px-6 sm:pt-6">{f.icon}</div>
              ) : null}
              <div className="p-5 sm:p-6">
                <h3 className="font-semibold">{f.title}</h3>
                <p className="mt-2 text-sm leading-relaxed opacity-75">{f.body}</p>
              </div>
            </article>
          </Stagger>
        ))}
      </div>
    </Band>
  );
}

function Solutions({ site, animate }: { site: PublishedSite; animate: boolean }) {
  return (
    <Band id="solutions" animate={animate} title="Built for how you run the place">
      <div className="grid gap-4 sm:grid-cols-2 sm:gap-5">
        {site.solutions.map((item, i) => (
          <Stagger key={item.id} animate={animate} index={i}>
            <Card media={item.media_url} mediaAlt={item.media_alt}>
              {item.audience && (
                <span className="text-xs font-semibold uppercase tracking-wide"
                      style={{ color: 'var(--site-primary)' }}>{item.audience}</span>
              )}
              <h3 className="mt-1 font-semibold">{item.title}</h3>
              <p className="mt-2 text-sm leading-relaxed opacity-75">{item.summary}</p>
              {item.body && item.body !== item.summary && (
                <p className="mt-2 text-sm leading-relaxed opacity-60">{item.body}</p>
              )}
            </Card>
          </Stagger>
        ))}
      </div>
    </Band>
  );
}

function Showcase({ site, animate }: { site: PublishedSite; animate: boolean }) {
  return (
    <Band id="showcase" animate={animate} title="What each person sees"
          blurb="One restaurant, from six different chairs.">
      <div className={GRID}>
        {site.showcase.map((item, i) => (
          <Stagger key={item.id} animate={animate} index={i}>
            <figure className="h-full overflow-hidden rounded-2xl border border-black/5 bg-white/60 shadow-sm">
              {item.media_url && (
                /* eslint-disable-next-line @next/next/no-img-element */
                <img src={item.media_url} alt={item.media_alt ?? item.title}
                     loading="lazy" decoding="async"
                     className="aspect-[4/3] w-full object-cover" />
              )}
              <figcaption className="p-5 sm:p-6">
                <h3 className="font-semibold">{item.title}</h3>
                {item.caption && <p className="mt-2 text-sm leading-relaxed opacity-75">{item.caption}</p>}
              </figcaption>
            </figure>
          </Stagger>
        ))}
      </div>
    </Band>
  );
}

function Pricing({ site, animate }: { site: PublishedSite; animate: boolean }) {
  return (
    <Band id="pricing" animate={animate} title="Plans"
          blurb="Prices are per restaurant, per month. GST is charged on top.">
      <div className={GRID}>
        {site.plans.map((p, i) => (
          <Stagger key={p.code} animate={animate} index={i}>
          <Card>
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
          </Stagger>
        ))}
      </div>
    </Band>
  );
}

function Testimonials({ site, animate }: { site: PublishedSite; animate: boolean }) {
  return (
    <Band id="testimonials" animate={animate} title="From restaurants using it">
      <div className={GRID}>
        {site.testimonials.map((t, i) => (
          <Stagger key={t.id} animate={animate} index={i}>
          <Card>
            <blockquote className="text-sm leading-relaxed">“{t.quote}”</blockquote>
            <p className="mt-4 text-sm font-semibold">{t.author_name}</p>
            <p className="text-xs opacity-65">
              {[t.author_role, t.business_name].filter(Boolean).join(' · ')}
            </p>
          </Card>
          </Stagger>
        ))}
      </div>
    </Band>
  );
}

function Faqs({ site, animate }: { site: PublishedSite; animate: boolean }) {
  return (
    <Band id="faq" animate={animate} title="Questions people ask">
      <Reveal enabled={animate}>
        <div className="mx-auto max-w-3xl divide-y divide-black/5 overflow-hidden rounded-2xl border border-black/5 bg-white/60">
          {site.faqs.map((f) => (
            <details key={f.id} className="group">
              {/* The whole row is the target, 48px tall, because a thumb
                  aiming at a line of text on a phone misses. */}
              <summary className="flex min-h-12 cursor-pointer list-none items-center gap-3 px-5 py-3 font-medium marker:hidden">
                <span className="flex-1">{f.question}</span>
                <span aria-hidden className="shrink-0 text-lg opacity-40 transition-transform group-open:rotate-45">+</span>
              </summary>
              <p className="px-5 pb-4 text-sm leading-relaxed opacity-75">{f.answer}</p>
            </details>
          ))}
        </div>
      </Reveal>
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
