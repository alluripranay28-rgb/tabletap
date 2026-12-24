'use client';

import { createContext, useCallback, useContext, useMemo, useSyncExternalStore } from 'react';
import {
  GUEST_LOCALES,
  guestFormat,
  guestText,
  isGuestLocale,
  localised,
  type GuestLocale,
  type GuestStringKey,
} from '@tabletap/shared';

/**
 * Which language this guest is reading in.
 *
 * A context rather than a prop, because the alternative is threading one
 * value through the menu, the cart, the review sheet, the bill panel, the
 * payment panel, the tracker and the service sheet — seven components that
 * have nothing else in common, where a forgotten prop shows up as one
 * English sentence in the middle of a Telugu screen.
 *
 * WHERE THE CHOICE LIVES
 *
 * In localStorage, per restaurant. The guest has no account and the QR
 * session is short; a cookie would be sent on every request for nothing,
 * and the server does not need to know. Per restaurant rather than global
 * because the same phone may be used at two places with different defaults.
 *
 * It is also recorded on the dining session, so staff can see which
 * language a table is reading and the printed bill can match. That write
 * happens in the app body, which holds the guest's Supabase client, and is
 * deliberately fire-and-forget: a guest who cannot reach the network should
 * still get a menu in their own language.
 */

type LocaleValue = {
  locale: GuestLocale;
  setLocale: (next: GuestLocale) => void;
  /** Our words. */
  t: (key: GuestStringKey) => string;
  /** Our words, with numbers in them. */
  f: (key: GuestStringKey, values: Record<string, string | number>) => string;
  /** Their words — the restaurant's, translated only if it supplied one. */
  own: (original: string, translations: Record<string, string> | null | undefined) => string;
  /** False until the stored choice has been read, so nothing flashes. */
  ready: boolean;
  chosen: boolean;
};

const LocaleContext = createContext<LocaleValue | null>(null);

export function useLocale(): LocaleValue {
  const value = useContext(LocaleContext);
  if (!value) throw new Error('useLocale outside a GuestLocaleProvider');
  return value;
}

/** The common case, for components that only need to read strings. */
export function useT(): (key: GuestStringKey) => string {
  return useLocale().t;
}

/**
 * localStorage, read the way React wants an external store read.
 *
 * The obvious version — read it in an effect and setState — renders twice
 * on every visit and is what the lint rule objects to. useSyncExternalStore
 * exists for exactly this shape: a value that lives outside React, with a
 * separate answer for the server, where there is no storage to read.
 *
 * The event is our own. `storage` only fires in *other* tabs, so without it
 * a change made here would not reach the subscribers in this one.
 */
const LOCALE_CHANGED = 'tabletap:locale';

function subscribe(onChange: () => void): () => void {
  window.addEventListener('storage', onChange);
  window.addEventListener(LOCALE_CHANGED, onChange);
  return () => {
    window.removeEventListener('storage', onChange);
    window.removeEventListener(LOCALE_CHANGED, onChange);
  };
}

function readStored(key: string): GuestLocale | null {
  try {
    const stored = window.localStorage.getItem(key);
    return isGuestLocale(stored) ? stored : null;
  } catch {
    // Private browsing, or storage disabled. The restaurant's default
    // applies and the picker shows; neither is worth an error message.
    return null;
  }
}

const onServer = () => null;
const yesOnClient = () => true;
const noOnServer = () => false;

export function GuestLocaleProvider({
  restaurantId,
  defaultLocale,
  children,
}: {
  restaurantId: string;
  defaultLocale: string;
  children: React.ReactNode;
}) {
  const fallback: GuestLocale = isGuestLocale(defaultLocale) ? defaultLocale : 'en';
  const key = `tabletap.locale.${restaurantId}`;

  const stored = useSyncExternalStore(subscribe, () => readStored(key), onServer);

  // False through the server render and the hydration that matches it, true
  // from the first client render onward. The picker needs this: without it
  // the server would have to guess, and a returning guest would see the big
  // "choose your language" panel flash before it collapsed into the header.
  const ready = useSyncExternalStore(subscribe, yesOnClient, noOnServer);

  const locale = stored ?? fallback;

  const setLocale = useCallback(
    (nextLocale: GuestLocale) => {
      try {
        window.localStorage.setItem(key, nextLocale);
      } catch {
        // Storage is unavailable; see readStored. The tap still has to do
        // something, so the event goes out either way and the choice holds
        // for as long as this page is open.
      }
      window.dispatchEvent(new Event(LOCALE_CHANGED));
    },
    [key],
  );

  // Keyed on the locale alone, because the locale is the only thing that
  // changes what they return. Rebuilding them whenever `ready` or `stored`
  // moves would be free in itself, but these three are read as effect and
  // memo dependencies all over the app — and a `t` with a new identity on
  // the first client render re-ran the effect that opens the dining
  // session, so one scan POSTed /api/session three times.
  const t = useCallback((k: GuestStringKey) => guestText(locale, k), [locale]);
  const f = useCallback(
    (k: GuestStringKey, v: Record<string, string | number>) => guestFormat(locale, k, v),
    [locale],
  );
  const own = useCallback(
    (original: string, translations: Record<string, string> | null | undefined) =>
      localised(original, translations, locale),
    [locale],
  );

  const value = useMemo<LocaleValue>(
    () => ({
      locale,
      setLocale,
      t,
      f,
      own,
      ready,
      chosen: stored !== null,
    }),
    [locale, setLocale, t, f, own, ready, stored],
  );

  return <LocaleContext.Provider value={value}>{children}</LocaleContext.Provider>;
}

/**
 * The picker itself.
 *
 * Shown large on the welcome screen when nobody has chosen yet, and small
 * in the header afterwards. Each language is written in its own script —
 * a guest who needs the Telugu menu is exactly the guest least helped by
 * the word "Telugu".
 */
export function LanguagePicker({ variant }: { variant: 'welcome' | 'header' | 'dropdown' }) {
  const { locale, setLocale, t } = useLocale();

  /* A real <select>, not a menu built out of divs.
   *
   * On a phone this opens the operating system's own wheel — big type,
   * dismissable, in the guest's own locale and already reachable by every
   * assistive technology they might be using. A hand-built dropdown would
   * be more styleable and worse at all four, for a control that is tapped
   * once a meal.
   *
   * It sits in the corner of the header because after the first tap this
   * is housekeeping: three cards across the top of the menu were asking
   * the question again on every screen, of a guest who had answered it. */
  if (variant === 'dropdown') {
    return (
      <select
        aria-label={t('language')}
        value={locale}
        onChange={(e) => setLocale(e.target.value as typeof locale)}
        className="min-h-[34px] shrink-0 rounded-lg border border-ink-300 surface px-2 text-xs text-ink-700"
      >
        {GUEST_LOCALES.map((l) => (
          <option key={l.code} value={l.code}>{l.native}</option>
        ))}
      </select>
    );
  }

  if (variant === 'header') {
    return (
      <div className="flex items-center gap-1" role="group" aria-label={t('language')}>
        {GUEST_LOCALES.map((l) => (
          <button
            key={l.code}
            type="button"
            onClick={() => setLocale(l.code)}
            aria-pressed={l.code === locale}
            className={`rounded-md px-2 py-1 text-xs transition-colors ${
              l.code === locale
                ? 'bg-[var(--action)] text-[var(--on-action)]'
                : 'text-ink-500 hover:bg-ink-100 hover:text-ink-900'
            }`}
          >
            {l.native}
          </button>
        ))}
      </div>
    );
  }

  return (
    <div className="motion-safe:animate-[fadeIn_250ms_ease-out]">
      <p className="text-sm text-ink-500">{t('chooseLanguage')}</p>
      <div className="mt-2 grid grid-cols-3 gap-2">
        {GUEST_LOCALES.map((l) => (
          <button
            key={l.code}
            type="button"
            onClick={() => setLocale(l.code)}
            aria-pressed={l.code === locale}
            className={`rounded-xl border px-3 py-3 text-center transition-all duration-200
              hover:-translate-y-0.5 hover:shadow-sm motion-reduce:transform-none ${
                l.code === locale
                  ? 'border-ink-900 bg-ink-50 ring-1 ring-ink-900'
                  : 'border-ink-200 hover:border-ink-300'
              }`}
          >
            <span className="block text-base font-medium text-ink-900">{l.native}</span>
          </button>
        ))}
      </div>
    </div>
  );
}
