'use client';

import {
  currentWindow,
  todayWindow,
  formatClock,
  type OpeningHour,
} from '@tabletap/shared';
import { useLocale, LanguagePicker } from './locale';
import { WelcomeIllustration } from './welcome-illustration';

/**
 * The first thing a scan opens.
 *
 * Before this, /t/<code> dropped the guest straight into the menu with a
 * one-line header. That works for someone who already knows where they are
 * and has eaten here before. It is a poor welcome for the person this
 * product is actually for: someone handed a QR code on a table, who wants
 * to know, in this order, that they are in the right place, that they are
 * at the right table, that the kitchen is open, and only then what there is
 * to eat.
 *
 * So this screen answers those four questions and offers two ways on:
 * the menu, and — for the second round, which is most of them — the orders
 * they already have. Everything on it is the restaurant's own data; nothing
 * here invents a fact about a business.
 */
export function WelcomeScreen({
  restaurantName,
  tagline,
  logoUrl,
  bannerUrl,
  welcomeMessage,
  tableLabel,
  address,
  phone,
  hours,
  timezone,
  onViewMenu,
  onTrackOrders,
  hasOrders,
}: {
  restaurantName: string;
  tagline: string | null;
  logoUrl: string | null;
  bannerUrl: string | null;
  welcomeMessage: string | null;
  tableLabel: string;
  address: string | null;
  phone: string | null;
  hours: OpeningHour[] | null;
  timezone: string;
  onViewMenu: () => void;
  onTrackOrders: () => void;
  hasOrders: boolean;
}) {
  const { t, f, chosen, ready } = useLocale();

  // Computed on the client, deliberately. Rendered on the server it would be
  // baked into a cached payload and go on claiming "Open" after closing time;
  // the page is force-dynamic, but a phone left on the table overnight is
  // not re-rendered either. Reading the clock where the clock is read keeps
  // the answer honest.
  const open = currentWindow(hours, timezone);
  const today = todayWindow(hours, timezone);

  const hoursLine = today
    ? f('openFromTo', { open: formatClock(today.open), close: formatClock(today.close) })
    : hours?.length
      ? t('closedToday')
      : null;

  // The band's own height, not padding's idea of it. The reference fixes
  // .banner at 190px and lets the drawing cover it; ours was 203px because
  // it grew to whatever its contents needed, which meant the illustration
  // was cropped differently on every phone.
  const initial = restaurantName.trim().charAt(0).toUpperCase() || '?';

  return (
    <div className="min-h-dvh pb-10 text-center" style={{ background: 'var(--bg)' }}>
      {/* ---- the band: 190px, as .banner ------------------------------ */}
      <header
        className="relative h-[190px] overflow-hidden"
        style={{ background: 'var(--action)', color: 'var(--on-action)' }}
      >
        {/* The restaurant's own photograph where it has one, as the
            prototype has it. Where it has none — which is every restaurant
            on its first day — two soft shapes carry the same warmth without
            a stock photo of somebody else's food standing in for theirs.
            Both are decoration: pointer events off, so neither can swallow
            a tap, and aria-hidden, so neither is read aloud. */}
        {bannerUrl ? (
          <>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img
              src={bannerUrl}
              alt=""
              aria-hidden
              className="animate-zoom pointer-events-none absolute inset-0 size-full object-cover"
            />
            {/* The name sits on top, and a photograph is not a background
                colour: without this the text lands on whatever the picture
                happens to be and some of it becomes unreadable. */}
            <div
              aria-hidden
              className="pointer-events-none absolute inset-0"
              style={{
                background:
                  'linear-gradient(to bottom, color-mix(in srgb, var(--action) 45%, transparent), color-mix(in srgb, var(--action) 88%, transparent))',
              }}
            />
          </>
        ) : (
          <>
            <WelcomeIllustration label={t('bannerAlt')} />
            {/* A readability guard, but a dark one rather than another
                wash of the brand colour: the drawing's own pot is painted
                in that colour, so tinting the whole band with it again
                swallowed the pot and left one flat orange rectangle. */}
            <div
              aria-hidden
              className="pointer-events-none absolute inset-0"
              style={{ background: 'linear-gradient(to bottom, rgba(28,25,23,0.55), rgba(28,25,23,0.2))' }}
            />
          </>
        )}

        {/* .bopen: the open/closed word is a tag pinned to the band's own
            top-right corner, white on the picture, not a pill in a row
            below the name. It is the first thing a guest checks and the
            reference puts it where the eye already is. */}
        <span
          className="absolute right-2.5 top-2.5 rounded-full border px-2 py-px text-[11px] font-bold"
          style={{ background: '#FFFFFF', color: '#292524', borderColor: '#FFFFFF' }}
        >
          {open ? t('openNow') : t('closedNow')}
        </span>

        {/* Only once a language has been chosen. On a first visit the full
            picker sits below, under the greeting, and showing both put the
            same three buttons on the screen twice. */}
        {ready && chosen && (
          <div className="absolute left-2.5 top-2.5">
            <LanguagePicker variant="header" />
          </div>
        )}

        {/* The name stays on the band, where the owner's own reference
            screenshot puts it. The prototype carries it below, in the h1,
            but that was settled earlier against a picture they supplied
            and is not a measurement to be corrected. */}
        {/* 40px of floor, not 20: the logo straddles the band's bottom
            edge by 34, and at 20 it sat across the tagline's last line.
            Measured, not guessed — the overlap was 14px. */}
        <div className="absolute inset-x-0 bottom-0 px-6 pb-10">
          <p className="text-[26px] font-bold leading-tight tracking-tight">{restaurantName}</p>
          {tagline && <p className="mt-1 text-sm opacity-90">{tagline}</p>}
        </div>
      </header>

      {/* ---- .wbody: 0 18px 22px, 10px between children ---------------- */}
      <div className="grid gap-2.5 px-[18px] pb-[22px]">
        {/* .wlogo: 68px, pulled up 34 so it straddles the band's edge, with
            a 4px ring in the page's own card colour so it reads as cut out
            of the band rather than laid on it. The initial stands in where
            a restaurant has uploaded nothing, which on day one is all of
            them — a grey circle would say the same thing worse. */}
        <span
          className="animate-pop z-10 -mt-[34px] grid size-[68px] shrink-0 justify-self-center place-items-center overflow-hidden rounded-full border-4"
          style={{ background: 'var(--accent)', color: '#292524', borderColor: 'var(--surface)' }}
        >
          {logoUrl ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={logoUrl} alt="" width={68} height={68} className="size-full object-cover" />
          ) : (
            <b className="text-2xl font-extrabold leading-none">{initial}</b>
          )}
        </span>

        <h1 className="animate-up text-[22px] font-bold leading-tight" style={{ color: 'var(--text)' }}>
          {f('welcomeToTable', { table: tableLabel })}
        </h1>

        <p
          className="animate-up text-sm leading-relaxed [animation-delay:100ms]"
          style={{ color: 'var(--muted)' }}
        >
          {/* The restaurant's own words where it has written any. Ours is the
              floor, not the default. */}
          {welcomeMessage ?? t('welcomeBlurb')}
        </p>

        {/* A language picker large enough to find, for the one visit where it
            matters most: the first, before any of the words below have been
            read. It shrinks into the band above once a choice is made. */}
        {ready && !chosen && (
          <div className="animate-up [animation-delay:200ms]">
            <LanguagePicker variant="welcome" />
          </div>
        )}

        {/* .info: a two-column description list on the soft tint, left
            aligned inside a centred card, 10px corners and 12px of padding.
            Ours was a divided white list that looked like a settings page. */}
        {(hoursLine || address || phone) && (
          <dl
            className="animate-up m-0 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1.5 rounded-[10px] p-3 text-left text-sm [animation-delay:300ms]"
            style={{ background: 'var(--color-soft)' }}
          >
            {hoursLine && <Fact label={t('hours')} value={hoursLine} />}
            {address && <Fact label={t('address')} value={address} />}
            {phone && (
              <Fact
                label={t('phone')}
                value={
                  // A phone number on a phone should dial. Nothing else on
                  // this screen leaves the app, so it is the one link.
                  <a href={`tel:${phone}`} className="underline underline-offset-2">
                    {phone}
                  </a>
                }
              />
            )}
          </dl>
        )}

        {/* .go: 54px tall, 16px type, and the glow the reference runs three
            times a second and a half after the screen settles — late enough
            that it reads as an invitation rather than as the page still
            loading. */}
        <button
          type="button"
          onClick={onViewMenu}
          className="animate-up pressable mt-1 min-h-[54px] w-full rounded-xl text-[16px] font-bold [animation-delay:400ms]"
          style={{ background: 'var(--action)', color: 'var(--on-action)' }}
        >
          {t('viewMenu')}
        </button>

        {/* Offered only when there is something to track. A button that leads
            to an empty list is a button that teaches people not to trust
            buttons. */}
        {hasOrders && (
          <button
            type="button"
            onClick={onTrackOrders}
            className="animate-up pressable min-h-[54px] w-full rounded-xl text-[16px] font-semibold [animation-delay:500ms]"
            style={{
              background: 'transparent',
              color: 'var(--text)',
              border: '1px solid var(--border)',
            }}
          >
            {t('trackMyOrders')}
          </button>
        )}
      </div>
    </div>
  );
}


/**
 * One row of .info — and deliberately not a wrapper element.
 *
 * The reference's panel is `grid-template-columns:auto 1fr`, which only
 * works if the dt and dd are children of the dl itself. Wrapping each pair
 * in a div, as this did, made every row its own grid item and the labels
 * stopped lining up with each other.
 */
function Fact({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <>
      <dt style={{ color: 'var(--muted)' }}>{label}</dt>
      <dd className="m-0 font-medium" style={{ color: 'var(--text)' }}>
        {value}
      </dd>
    </>
  );
}

/** A dish photo that leaves no hole behind when the URL is dead. */
