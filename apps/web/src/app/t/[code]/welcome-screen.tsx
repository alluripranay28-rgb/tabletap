'use client';

import { useState } from 'react';
import {
  formatPaise,
  currentWindow,
  todayWindow,
  formatClock,
  type OpeningHour,
} from '@tabletap/shared';
import { useLocale, LanguagePicker } from './locale';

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
  popular,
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
  popular: { name: string; pricePaise: number; imageUrl: string | null } | null;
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

  return (
    <div className="min-h-dvh pb-10" style={{ background: 'var(--bg)' }}>
      {/* ---- the band: who and where ---------------------------------- */}
      <header
        className="relative overflow-hidden px-6 pb-8 pt-7"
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
              className="pointer-events-none absolute inset-0 size-full object-cover"
            />
            {/* The name and pills sit on top, and a photograph is not a
                background colour: without this the text lands on whatever
                the picture happens to be and some of it becomes unreadable. */}
            <div
              aria-hidden
              className="pointer-events-none absolute inset-0"
              style={{
                background:
                  'linear-gradient(to bottom, color-mix(in srgb, var(--action) 55%, transparent), color-mix(in srgb, var(--action) 88%, transparent))',
              }}
            />
          </>
        ) : (
          <>
            <div
              aria-hidden
              className="pointer-events-none absolute -right-16 -top-20 size-56 rounded-full"
              style={{ background: 'var(--accent)', opacity: 0.35 }}
            />
            <div
              aria-hidden
              className="pointer-events-none absolute -bottom-24 -left-10 size-48 rounded-full"
              style={{ background: '#ffffff', opacity: 0.08 }}
            />
          </>
        )}

        {/* Only once a language has been chosen. On a first visit the full
            picker sits below, under the greeting, and showing both put the
            same three buttons on the screen twice. */}
        <div className="relative flex min-h-[1.75rem] justify-end">
          {ready && chosen && <LanguagePicker variant="header" />}
        </div>

        <div className="relative mt-2 flex flex-col items-center text-center">
          {logoUrl && (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={logoUrl}
              alt=""
              width={64}
              height={64}
              className="mb-3 size-16 rounded-2xl object-cover ring-2 ring-white/40"
            />
          )}
          <h1 className="text-[1.75rem] font-bold leading-tight tracking-tight">
            {restaurantName}
          </h1>
          {tagline && <p className="mt-1 text-sm opacity-90">{tagline}</p>}

          <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
            <span className="rounded-full bg-white/20 px-3.5 py-1.5 text-sm font-medium">
              {t('table')} {tableLabel}
            </span>
            {hoursLine && (
              <span className="rounded-full bg-white/20 px-3.5 py-1.5 text-sm font-medium">
                {open ? hoursLine : t('closedNow')}
              </span>
            )}
          </div>
        </div>
      </header>

      {/* ---- the greeting --------------------------------------------- */}
      <section className="px-6 pt-6">
        <h2 className="text-xl font-semibold" style={{ color: 'var(--text)' }}>
          {f('welcomeToTable', { table: tableLabel })}
        </h2>
        <p className="mt-2 text-sm leading-relaxed" style={{ color: 'var(--muted)' }}>
          {/* The restaurant's own words where it has written any. Ours is the
              floor, not the default. */}
          {welcomeMessage ?? t('welcomeBlurb')}
        </p>

        {/* A language picker large enough to find, for the one visit where it
            matters most: the first, before any of the words below have been
            read. It shrinks into the band above once a choice is made. */}
        {ready && !chosen && (
          <div className="mt-5">
            <LanguagePicker variant="welcome" />
          </div>
        )}
      </section>

      {/* ---- one dish, as a taste of the menu -------------------------- */}
      {popular && (
        <section className="mt-6 px-6">
          <div
            className="flex items-center gap-3 rounded-2xl p-3"
            style={{ background: 'var(--surface)', border: '1px solid var(--border)' }}
          >
            <PopularPhoto src={popular.imageUrl} />
            <div className="min-w-0 flex-1">
              <span
                className="inline-block rounded-md px-2 py-0.5 text-[0.7rem] font-semibold"
                style={{ background: 'var(--accent)', color: 'var(--on-accent)' }}
              >
                {t('bestseller')}
              </span>
              <p
                className="mt-1 truncate text-[0.95rem] font-semibold"
                style={{ color: 'var(--text)' }}
              >
                {popular.name}
              </p>
              <p className="text-sm" style={{ color: 'var(--muted)' }}>
                {formatPaise(popular.pricePaise)}
              </p>
            </div>
          </div>
        </section>
      )}

      {/* ---- the facts a guest looks for ------------------------------- */}
      {(hoursLine || address || phone) && (
        <section className="mt-6 px-6">
          <dl
            className="divide-y rounded-2xl px-4"
            style={{ background: 'var(--surface)', borderColor: 'var(--border)' }}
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
        </section>
      )}

      {/* ---- the two ways on ------------------------------------------- */}
      <div className="mt-7 space-y-3 px-6">
        <button
          type="button"
          onClick={onViewMenu}
          className="w-full rounded-2xl py-4 text-base font-semibold transition active:scale-[0.99]"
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
            className="w-full rounded-2xl py-4 text-base font-semibold transition active:scale-[0.99]"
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

function Fact({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div
      className="flex items-start justify-between gap-6 py-3"
      style={{ borderColor: 'var(--border)' }}
    >
      <dt className="shrink-0 text-sm" style={{ color: 'var(--muted)' }}>
        {label}
      </dt>
      <dd className="text-right text-sm font-medium" style={{ color: 'var(--text)' }}>
        {value}
      </dd>
    </div>
  );
}

/** A dish photo that leaves no hole behind when the URL is dead. */
function PopularPhoto({ src }: { src: string | null }) {
  const [broken, setBroken] = useState(false);
  if (!src || broken) {
    return (
      <div
        className="size-16 shrink-0 rounded-xl"
        style={{ background: 'var(--border)' }}
        aria-hidden
      />
    );
  }
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={src}
      alt=""
      width={64}
      height={64}
      className="size-16 shrink-0 rounded-xl object-cover"
      onError={() => setBroken(true)}
    />
  );
}
