import type { Metadata } from 'next';
import Link from 'next/link';
import { getImageProps } from 'next/image';
import { websiteArtwork, isVideo } from '@/lib/website-media';
import { redirect } from 'next/navigation';
import { ROLE_HOME } from '@tabletap/shared';
import { getStaffIdentity, isPlatformAdmin } from '@/lib/auth';
import { Reveal } from './reveal';
import { publicPageMetadata } from '@/lib/website-seo';
import {
  flag, getPublishedSite, list, rupees, section, text,
  type PublishedSite, type SiteDoc, type SiteFeature, type SiteShowcase,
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
  return publicPageMetadata(site);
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

  /* One table, three groups. `benefit` is what the restaurant gets out of
     it, `journey` is one guest's evening in order, and the rest is what the
     software does. Anything with an unknown category falls in with the
     third, so a row added in the editor shows up somewhere rather than
     disappearing. */
  const benefits = site.features.filter((f) => f.category === 'benefit');
  const journey = site.features.filter((f) => f.category === 'journey');
  const what = site.features.filter(
    (f) => f.category !== 'benefit' && f.category !== 'journey');

  return (
    <div style={palette} className="marketing-site min-h-dvh">
      <noscript><style>{'.marketing-site .reveal{opacity:1;transform:none;transition:none}'}</style></noscript>
      <a href="#main-content" className="site-skip-link">Skip to main content</a>
      <div style={{ background: 'var(--site-bg)', color: 'var(--site-ink)' }}>
        <SiteHeader name={name} links={list<NavLink>(header, 'links')} />

        <main id="main-content" tabIndex={-1}>
          <Hero home={home} animate={animate} />
          {benefits.length > 0 && <Benefits items={benefits} animate={animate} />}
          {what.length > 0 && <Features items={what} home={home} animate={animate} />}
          {journey.length > 0 && <Journey steps={journey} animate={animate} />}
          {site.solutions.length > 0 && <Solutions site={site} animate={animate} />}
          {site.showcase.length > 0 && <Showcase site={site} animate={animate} />}
          {site.plans.length > 0 && <Pricing site={site} animate={animate} />}
          {site.testimonials.length > 0 && <Testimonials site={site} animate={animate} />}
          {site.faqs.length > 0 && <Faqs site={site} animate={animate} />}
          <CallToAction animate={animate} name={name} />
        </main>

        <SiteFooter site={site} name={name} />
      </div>
    </div>
  );
}

/* The monogram from the brand kit, inline rather than fetched: it is four
   shapes, and a 700-byte request for them would still cost a round trip.
   Navy #0B1F3B and orange #FF6A00 are the kit's own two colours, written
   out here because this mark is the brand's and not the restaurant's — it
   must not follow --site-primary when an operator changes that. */
function Monogram() {
  return (
    <svg aria-hidden viewBox="0 0 512 512" className="h-7 w-7 shrink-0">
      <rect width="512" height="512" rx="96" fill="#0B1F3B" />
      <path fill="#FFFFFF" d="M86 150H250V190H189V362H147V190H86Z" />
      <path fill="#FF6A00" d="M262 150H426V190H365V362H323V190H262Z" />
    </svg>
  );
}

function SiteHeader({ name, links }: { name: string; links: NavLink[] }) {
  const shown = links.filter((l) => l.label && l.href);
  return (
    <header className="sticky top-0 z-20 border-b border-black/5 backdrop-blur"
            style={{ background: 'color-mix(in oklab, var(--site-bg) 88%, transparent)' }}>
      <div className="mx-auto max-w-6xl px-4 sm:px-5">
        <div className="flex items-center gap-3 py-3">
          <a href="#top" className="flex items-center gap-2 text-lg font-bold tracking-tight">
            {/* The mark only stands next to the name it belongs to. An
                operator who renames the site in the admin screen gets their
                own name on its own, not somebody else's monogram beside it. */}
            {name === 'TableTap' && <Monogram />}
            {name}
          </a>

          {/* Wide enough and the links sit on the bar. They used to be
              hidden below 640px, which left a phone with a header that
              offered only the staff login — the one thing a visitor to a
              marketing page is not looking for. */}
          <nav aria-label="Main navigation" className="ml-auto hidden items-center gap-5 text-sm md:flex">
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
          <nav aria-label="Main navigation" className="-mx-4 flex gap-4 overflow-x-auto px-4 pb-2 text-sm md:hidden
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

// Preserve the existing image classes and layout in every placement; the
// same slot can now display a muted, looping video or an animated image.
function WebsiteMedia({ src, alt, mime, description, className, loading = 'lazy' }: {
  src: string; alt: string; mime?: string | null; description?: string | null; className: string;
  loading?: 'eager' | 'lazy';
}) {
  if (isVideo(mime, src)) return <video src={src} aria-label={alt || undefined} aria-hidden={!alt || undefined}
    title={description || undefined} className={className} autoPlay muted loop playsInline preload="metadata" />;
  const artwork = websiteArtwork(src, process.env.NEXT_PUBLIC_SUPABASE_URL);
  const image = artwork?.kind === 'card' && className.includes('aspect-[10/7]') ? getImageProps({
    src, alt, width: artwork.width, height: artwork.height, sizes: '(min-width: 1152px) 356px, (min-width: 1024px) 31vw, (min-width: 640px) 47vw, 100vw', loading,
  }).props : null;
  // eslint-disable-next-line @next/next/no-img-element
  return <img {...image} src={image?.src ?? src} alt={alt} aria-hidden={!alt || undefined} title={description || undefined}
    loading={loading} decoding="async" className={image ? className + " h-auto" : className} />;
}

function Hero({ home, animate }: { home: SiteDoc; animate: boolean }) {
  const cta = text(home, 'cta_label');
  const ctaHref = text(home, 'cta_href');
  const art = text(home, 'hero_image');
  const artwork = websiteArtwork(art, process.env.NEXT_PUBLIC_SUPABASE_URL);
  const hero = artwork?.kind === 'hero' ? artwork : null;
  const heroImage = hero ? getImageProps({
    src: art, alt: '', width: hero.width, height: hero.height,
    sizes: '(min-width: 1024px) 254px, 224px', loading: 'eager',
    fetchPriority: 'high',
  }).props : null;
  /* Centred while the picture is below the words; left-aligned once it
     moves beside them, because a centred paragraph next to a picture
     leaves a ragged edge down the middle of the page. */
  const side = art ? 'text-center lg:text-left' : 'text-center';
  return (
    <section id="top" className="relative overflow-hidden">
      {/* Two soft lights behind the words, in the brand's own two colours.
          Pointer-events off and aria-hidden: it is weather, not content. */}
      <div aria-hidden className="pointer-events-none absolute inset-0"
           style={{ background:
             'radial-gradient(60rem 32rem at 12% -10%, color-mix(in oklab, var(--site-accent) 28%, transparent), transparent 70%),' +
             'radial-gradient(48rem 30rem at 95% 0%, color-mix(in oklab, var(--site-primary) 16%, transparent), transparent 70%)' }} />
      <div className="relative mx-auto max-w-6xl px-5 py-14 sm:py-20 lg:py-24">
      <div className={art
        ? 'grid items-center gap-10 lg:grid-cols-[1.05fr_1fr] lg:gap-14'
        : ''}>
      <div className={side}>
      <Reveal enabled={animate}>
        <p className={`mb-4 inline-flex items-center gap-2 rounded-full border px-3 py-1 text-xs font-semibold ${art ? '' : 'mx-auto'}`}
           style={{ borderColor: 'color-mix(in oklab, var(--site-primary) 25%, transparent)',
                    background: 'color-mix(in oklab, var(--site-primary) 8%, transparent)',
                    color: 'var(--site-primary)' }}>
          <span aria-hidden className="inline-block h-1.5 w-1.5 rounded-full"
                style={{ background: 'var(--site-primary)' }} />
          For restaurants in India
        </p>
      </Reveal>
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
            <p className="mt-3 text-sm opacity-85">{text(home, 'cta_note')}</p>
          )}
        </Reveal>
      )}
      </div>
      {art && (
        <Reveal enabled={animate} delay={120}>
            {hero ? (<>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img {...heroImage} src={heroImage?.src ?? art} alt={text(home, 'hero_image_alt')} aria-hidden={!text(home, 'hero_image_alt') || undefined} title={text(home, 'hero_image_description') || undefined}
               loading="eager" fetchPriority="high" decoding="async"
               style={hero ? { aspectRatio: '700 / 1500',
                 width: 'min(100%, 700px, calc(var(--hero-height) * 7 / 15))', height: 'auto' } : undefined}
               className="mx-auto max-h-[30rem] w-auto max-w-full rounded-[28px] shadow-2xl lg:max-h-[34rem] [--hero-height:30rem] lg:[--hero-height:34rem]" />
            </>) : (
          <WebsiteMedia src={art} alt={text(home, 'hero_image_alt')} mime={text(home, 'hero_image_mime')}
               description={text(home, 'hero_image_description')} loading="eager"
               className="mx-auto max-h-[30rem] w-auto max-w-full rounded-[28px] shadow-2xl lg:max-h-[34rem]" />
            )}
        </Reveal>
      )}
      </div>
      </div>
    </section>
  );
}

/* Three tones, alternated down the page. Flat cream from top to bottom
   read as one long column with headings in it; a change of ground is what
   tells the eye that a new subject has started. `paper` is mixed from the
   owner's own background rather than set to white, so a dark or unusual
   brand colour does not suddenly produce a white stripe. */
const TONE = {
  cream: {},
  paper: { background: 'color-mix(in oklab, var(--site-bg) 45%, white)' },
  tint: { background: 'color-mix(in oklab, var(--site-accent) 12%, var(--site-bg))' },
} as const;

function Band({ id, label, title, blurb, animate, tone = 'cream', children }: {
  id: string; label?: string; title: string; blurb?: string; animate: boolean;
  tone?: keyof typeof TONE; children: React.ReactNode;
}) {
  return (
    /* scroll-mt so a link to #pricing does not land with the heading
       underneath the sticky header. */
    <section id={id} className="scroll-mt-24" style={TONE[tone]}>
      <div className="mx-auto max-w-6xl px-5 py-14 sm:py-20">
        <Reveal enabled={animate}>
          {label && (
            <p className="text-center text-xs font-bold uppercase tracking-[0.16em]"
               style={{ color: 'var(--site-primary)' }}>{label}</p>
          )}
          <h2 className="mt-2 text-center text-xl font-bold tracking-tight sm:text-2xl lg:text-3xl">{title}</h2>
          {blurb && <p className="mx-auto mt-3 max-w-2xl text-center text-sm opacity-70 sm:text-base">{blurb}</p>}
        </Reveal>
        <div className="mt-8 sm:mt-12">{children}</div>
      </div>
    </section>
  );
}

/* The last thing on the page before the footer, in full colour, because a
   page that simply stops at the FAQ leaves the reader with nowhere to go.
   It points at what is already on this page: there is no address to write
   to yet, and inventing one would be worse than not having it. */
function CallToAction({ animate, name }: { animate: boolean; name: string }) {
  return (
    <section className="px-5 py-4">
      <Reveal enabled={animate}>
        <div className="mx-auto max-w-6xl overflow-hidden rounded-3xl px-6 py-14 text-center sm:px-10"
             style={{ background: 'var(--site-primary)' }}>
          <h2 className="mx-auto max-w-2xl text-xl font-bold leading-snug text-white sm:text-2xl lg:text-3xl">
            Your tables already have the hard part: the guests.
          </h2>
          <p className="mx-auto mt-3 max-w-xl text-sm text-white sm:text-base">
            {name} is the rest of it — the code on the table, the screen in the
            kitchen, the bill that settles where they are sitting.
          </p>
          <div className="mt-8 flex flex-wrap items-center justify-center gap-3">
            <a href="#pricing"
               className="inline-flex min-h-12 items-center rounded-xl bg-white px-6 text-base font-semibold transition-opacity hover:opacity-90"
               style={{ color: 'var(--site-primary)' }}>
              See the plans
            </a>
            <a href="#faq"
               className="inline-flex min-h-12 items-center rounded-xl border border-white/40 px-6 text-base font-medium text-white transition-colors hover:bg-white/10">
              Read the questions first
            </a>
          </div>
        </div>
      </Reveal>
    </section>
  );
}

/** One column at a phone's width, two on a tablet, three on a desktop. */
const GRID = 'grid gap-4 sm:grid-cols-2 sm:gap-5 lg:grid-cols-3';

function Card({ children, media, mediaAlt, mediaMime, mediaDescription }: {
  children: React.ReactNode; media?: string | null; mediaAlt?: string | null; mediaMime?: string | null; mediaDescription?: string | null;
}) {
  return (
    <div className="flex h-full flex-col overflow-hidden rounded-2xl border border-black/5 bg-white/60 shadow-sm">
      {media && (
        <WebsiteMedia src={media} alt={mediaAlt ?? ''} mime={mediaMime} description={mediaDescription} className="aspect-[10/7] w-full object-cover" />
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

function Features({ items, home, animate }: {
  items: SiteFeature[]; home: SiteDoc; animate: boolean;
}) {
  return (
    <Band id="features" animate={animate} tone="cream" label="On the floor"
          title={text(home, 'features_title') || 'What it does'}
          blurb={text(home, 'features_blurb') || undefined}>
      <div className={GRID}>
        {items.map((f, i) => (
          <Stagger key={f.id} animate={animate} index={i}>
            <article className="flex h-full flex-col overflow-hidden rounded-2xl border border-black/5 bg-white/60 shadow-sm">
              {f.media_url ? (
                /* Keep the original card geometry and decorative fallback. */
                <WebsiteMedia src={f.media_url} alt={f.media_mime !== undefined ? f.media_alt ?? '' : ''} mime={f.media_mime} description={f.media_description}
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

/* Why it is worth having, before what it is. A restaurant does not buy a
   kitchen display; it buys an evening that goes better.
   This band was text only for a while, on the argument that a picture
   beside a claim only makes it look like an advertisement. It has pictures
   now, and the argument was answered rather than ignored: they are our own
   drawings in our own two colours, they say nothing the words do not, and
   they are marked decorative so a screen reader is not read the claim
   twice. They were photographs for a day — see docs/brand.md for why they
   are not any more, and docs/website-photos.md for what they were. */
function Benefits({ items, animate }: { items: SiteFeature[]; animate: boolean }) {
  return (
    <Band id="why" animate={animate} tone="paper" label="Why restaurants take it"
          title="What you get out of it"
          blurb="Not what the software has. What is different about the evening.">
      <div className={GRID}>
        {items.map((f, i) => (
          <Stagger key={f.id} animate={animate} index={i}>
            <article className="flex h-full flex-col overflow-hidden rounded-2xl border border-black/5 bg-white/60 shadow-sm">
              {f.media_url && (
                <WebsiteMedia src={f.media_url} alt={f.media_mime !== undefined ? f.media_alt ?? '' : ''} mime={f.media_mime} description={f.media_description}
                     className="aspect-[10/7] w-full object-cover" />
              )}
              <div className="flex gap-3 p-5 sm:p-6">
                {f.icon && (
                  <span aria-hidden
                        className="mt-0.5 grid size-8 shrink-0 place-items-center rounded-lg text-sm"
                        style={{ background: 'color-mix(in oklab, var(--site-primary) 10%, transparent)' }}>
                    {f.icon}
                  </span>
                )}
                <div>
                  <h3 className="font-semibold">{f.title}</h3>
                  <p className="mt-1.5 text-sm leading-relaxed opacity-75">{f.body}</p>
                </div>
              </div>
            </article>
          </Stagger>
        ))}
      </div>
    </Band>
  );
}

/* One guest's evening, in order, on a single line down the page — because
   the point of the section is that it is a sequence, and a grid of six
   equal cards is not a sequence. */
function Journey({ steps, animate }: { steps: SiteFeature[]; animate: boolean }) {
  return (
    <Band id="journey" animate={animate} tone="tint" label="From the door to the bill"
          title="A guest's evening"
          blurb="The same hour, from where the guest is sitting — and the screen each step happens on.">
      <ol className="mx-auto max-w-3xl">
        {steps.map((s, i) => (
          <Reveal key={s.id} enabled={animate} delay={Math.min(i, 5) * 70} as="li"
                  className={`relative flex gap-5 ${animate ? 'pb-0' : 'pb-8 last:pb-0'}`}>
              {/* The thread between the steps, stopping at the last one.
                  aria-hidden: the ordered list already says it is a
                  sequence, and a screen reader should not meet a line. */}
              {i < steps.length - 1 && (
                <span aria-hidden className="absolute left-[19px] top-10 bottom-0 w-px"
                      style={{ background: 'color-mix(in oklab, var(--site-primary) 25%, transparent)' }} />
              )}
              <span aria-hidden
                    className="z-10 grid size-10 shrink-0 place-items-center rounded-full text-sm font-bold text-white"
                    style={{ background: 'var(--site-primary)' }}>
                {s.icon || i + 1}
              </span>
              <div className="flex-1 pt-1.5">
                <h3 className="font-semibold">{s.title}</h3>
                <p className="mt-1.5 text-sm leading-relaxed opacity-75">{s.body}</p>
                {s.media_url && (
                  /* The screen this step happens on. Decorative: the step
                     above already says what it is, and a screen reader
                     should not be read the picture of the sentence it has
                     just heard. */
                  <div className="mt-4 flex max-w-xs items-center justify-center overflow-hidden rounded-xl p-2.5"
                       style={{ background: 'color-mix(in oklab, var(--site-ink) 92%, black)' }}>
                    <WebsiteMedia src={s.media_url} alt={s.media_mime !== undefined ? s.media_alt ?? '' : ''} mime={s.media_mime} description={s.media_description}
                         className="max-h-56 w-auto max-w-full rounded-md shadow-lg" />
                  </div>
                )}
              </div>
          </Reveal>
        ))}
      </ol>
    </Band>
  );
}

function Solutions({ site, animate }: { site: PublishedSite; animate: boolean }) {
  return (
    <Band id="solutions" animate={animate} tone="paper" label="Whatever kind of place it is"
          title="Built for how you run it">
      <div className="grid gap-4 sm:grid-cols-2 sm:gap-5">
        {site.solutions.map((item, i) => (
          <Stagger key={item.id} animate={animate} index={i}>
            <Card media={item.media_url} mediaAlt={item.media_alt} mediaMime={item.media_mime} mediaDescription={item.media_description}>
              {item.audience && (
                <span className="text-xs font-semibold uppercase tracking-wide"
                      style={{ color: 'var(--site-primary)' }}>{item.audience}</span>
              )}
              <h3 className="mt-1 font-semibold">{item.title}</h3>
              <p className="mt-2 text-sm leading-relaxed opacity-75">{item.summary}</p>
              {item.body && item.body !== item.summary && (
                <p className="mt-2 text-sm leading-relaxed opacity-85">{item.body}</p>
              )}
            </Card>
          </Stagger>
        ))}
      </div>
    </Band>
  );
}

/* A still of a screen and a recording of one want different frames. A
   screenshot sits in a fixed 4:3 window so the grid stays even; a recording
   is left at its own shape, because a phone held upright letterboxed into
   4:3 comes out too small to read the words it was taken for. */
function ShowcaseCard({ item, moving = false }: { item: SiteShowcase; moving?: boolean }) {
  return (
    <figure className="h-full overflow-hidden rounded-2xl border border-black/5 bg-white/60 shadow-sm">
      {item.media_url && (
        <div className={`flex items-center justify-center p-3 ${moving ? '' : 'aspect-[4/3]'}`}
             style={{ background: 'color-mix(in oklab, var(--site-ink) 92%, black)' }}>
          {/* object-contain, not cover: these are screens, and a
              phone screen cropped to 4:3 loses its own header. */}
          <WebsiteMedia src={item.media_url} alt={item.media_alt ?? item.title} mime={item.media_mime} description={item.media_description}
               className={moving
                 ? 'max-h-[30rem] w-auto max-w-full rounded-lg shadow-lg'
                 : 'max-h-full w-auto max-w-full rounded-lg object-contain shadow-lg'} />
        </div>
      )}
      <figcaption className="p-5 sm:p-6">
        {moving && (
          <span className="mb-2 inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[0.7rem] font-semibold uppercase tracking-wide"
                style={{ background: 'color-mix(in oklab, var(--site-accent) 20%, transparent)' }}>
            <span aria-hidden className="size-1.5 rounded-full" style={{ background: 'var(--site-primary)' }} />
            Recorded in the app
          </span>
        )}
        <h3 className="font-semibold">{item.title}</h3>
        {item.caption && <p className="mt-2 text-sm leading-relaxed opacity-75">{item.caption}</p>}
      </figcaption>
    </figure>
  );
}

function Showcase({ site, animate }: { site: PublishedSite; animate: boolean }) {
  const recordings = site.showcase.filter((s) => s.kind === 'video');
  const stills = site.showcase.filter((s) => s.kind !== 'video');
  return (
    <Band id="showcase" animate={animate} tone="cream" label="Six chairs"
          title="What each person sees"
          blurb="One restaurant, seen from where each of them is standing.">
      {recordings.length > 0 && (
        <div className={`${GRID} mb-10`}>
          {recordings.map((item, i) => (
            <Stagger key={item.id} animate={animate} index={i}>
              <ShowcaseCard item={item} moving />
            </Stagger>
          ))}
        </div>
      )}
      <div className={GRID}>
        {stills.map((item, i) => (
          <Stagger key={item.id} animate={animate} index={i}>
            <ShowcaseCard item={item} />
          </Stagger>
        ))}
      </div>
    </Band>
  );
}

function Pricing({ site, animate }: { site: PublishedSite; animate: boolean }) {
  return (
    <Band id="pricing" animate={animate} tone="paper" label="What it costs"
          title="Plans"
          blurb="Per restaurant, per month. GST is charged on top.">
      <div className={GRID}>
        {site.plans.map((p, i) => (
          <Stagger key={p.code} animate={animate} index={i}>
          <Card>
            <h3 className="font-semibold">{p.name}</h3>
            {p.tagline && <p className="mt-1 text-sm opacity-70">{p.tagline}</p>}
            <p className="mt-4 text-3xl font-bold">
              {rupees(p.price_monthly_paise)}
              <span className="text-base font-normal opacity-85"> / month</span>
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
    <Band id="testimonials" animate={animate} tone="cream" label="In their words"
          title="From restaurants using it">
      <div className={GRID}>
        {site.testimonials.map((t, i) => (
          <Stagger key={t.id} animate={animate} index={i}>
          <Card>
            <blockquote className="text-sm leading-relaxed">“{t.quote}”</blockquote>
            <p className="mt-4 text-sm font-semibold">{t.author_name}</p>
            <p className="text-xs opacity-85">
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
    <Band id="faq" animate={animate} tone="paper" label="Before you decide"
          title="Questions people ask">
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
  const hasSocial = list<NavLink>(social, 'links').filter((l) => l.label && l.href).length > 0;

  return (
    /* Dark, so the page closes rather than fades. The ink is the owner's,
       mixed down to a near-black that still carries their colour, and the
       text on it is plain white at reduced opacity — fixed values, not
       `opacity-70` over an unknown ground. */
    <footer className="px-5 py-14 text-white"
            style={{ background: 'color-mix(in oklab, var(--site-ink) 92%, black)' }}>
      <div className="mx-auto grid max-w-6xl gap-10 sm:grid-cols-2 lg:grid-cols-5">
        <div>
          <p className="text-lg font-bold">{name}</p>
          <div aria-hidden className="mt-3 h-1 w-10 rounded-full"
               style={{ background: 'var(--site-accent)' }} />
          {text(footer, 'note') && <p className="mt-4 text-sm leading-relaxed text-white/80">{text(footer, 'note')}</p>}
        </div>

        {list<FooterColumn>(footer, 'columns').map((col, i) => (
          <div key={col.heading ?? i}>
            <p className="text-xs font-bold uppercase tracking-[0.14em] text-white/75">{col.heading}</p>
            <ul className="mt-3 space-y-2 text-sm text-white/75">
              {(col.links ?? []).filter((l) => l.label && l.href).map((l) => (
                <li key={l.href}>
                  <a href={l.href} className="transition-colors hover:text-white">{l.label}</a>
                </li>
              ))}
            </ul>
          </div>
        ))}

        {(hasContact || hasSocial) && (
        <div>
          {/* A "Contact" heading with nothing under it is worse than no
              heading: it reads as a way to reach somebody that has been
              left blank. Shown only when there is something to show. */}
          {hasContact && (
            <>
              <p className="text-xs font-bold uppercase tracking-[0.14em] text-white/75">Contact</p>
              <ul className="mt-3 space-y-2 text-sm text-white/75">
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

          {hasSocial && (
            <ul className="mt-5 flex flex-wrap gap-3 text-sm text-white/75">
              {list<NavLink>(social, 'links').filter((l) => l.label && l.href).map((l) => (
                <li key={l.href}>
                  <a href={l.href} rel="noopener noreferrer nofollow" target="_blank"
                     className="hover:underline">{l.label}</a>
                </li>
              ))}
            </ul>
          )}
        </div>
        )}
      </div>

      <div className="mx-auto mt-12 flex max-w-6xl flex-wrap items-center gap-x-5 gap-y-2 border-t border-white/10 pt-6 text-sm text-white/75">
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
        Log in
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
        Log in
      </Link>
    </Shell>
  );
}
