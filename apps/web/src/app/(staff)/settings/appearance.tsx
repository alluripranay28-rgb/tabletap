'use client';

import { useCallback, useMemo, useRef, useState } from 'react';
import { THEME_LIST, themeFor, themeVars, type ThemeKey } from '@tabletap/shared';
import { createClient } from '@/lib/supabase/client';

/**
 * Appearance — the one screen a restaurant uses to make the guest menu
 * look like their place rather than like this product.
 *
 * It lives in the owner's settings, not the platform console, because a
 * restaurant should not have to ask anyone to change its own logo. The
 * platform curates the dish photographs, which are shared; everything here
 * belongs to one restaurant and nobody else sees it.
 *
 * Four things, in the order an owner thinks about them: which kind of place
 * this is (theme), its colours, its mark (logo), and the picture at the top
 * of the menu (banner).
 *
 * The preview on the right is the real guest menu card rendered with the
 * real tokens, not a drawing of one. A preview that is a separate
 * implementation is a preview that lies the first time either side changes.
 */

type Branding = {
  id: string;
  name: string;
  logo_url: string | null;
  banner_url: string | null;
  brand_primary: string | null;
  brand_accent: string | null;
  menu_theme_key: string;
  welcome_message: string | null;
};

type Props = {
  restaurant: Branding;
  onPatch: (patch: Partial<Branding>) => void;
};

/**
 * Relative luminance, then the WCAG contrast ratio.
 *
 * This is here because the colour picker is the one control on this screen
 * that can make the menu unusable. An owner who picks a pale yellow action
 * colour gets white text on pale yellow, and the "Add" button becomes
 * invisible to everyone — which, per the research behind the themes,
 * matters far more to orders than which hue was chosen. So the screen says
 * so, and offers black text instead of white when that reads better.
 */
function luminance(hex: string): number {
  const h = hex.replace('#', '');
  if (h.length !== 6) return 0;
  const channel = (pair: string) => {
    const v = parseInt(pair, 16) / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(h.slice(0, 2)) + 0.7152 * channel(h.slice(2, 4)) + 0.0722 * channel(h.slice(4, 6));
}

function contrast(a: string, b: string): number {
  const la = luminance(a);
  const lb = luminance(b);
  const lighter = Math.max(la, lb);
  const darker = Math.min(la, lb);
  return (lighter + 0.05) / (darker + 0.05);
}

/** The readable label colour for a given background, and how well it reads. */
function labelFor(bg: string): { colour: string; ratio: number } {
  const onWhite = contrast(bg, '#ffffff');
  const onBlack = contrast(bg, '#111111');
  return onWhite >= onBlack
    ? { colour: '#ffffff', ratio: onWhite }
    : { colour: '#111111', ratio: onBlack };
}

export function AppearanceSection({ restaurant, onPatch }: Props) {
  const [busy, setBusy] = useState<'logo' | 'banner' | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const logoInput = useRef<HTMLInputElement>(null);
  const bannerInput = useRef<HTMLInputElement>(null);

  const theme = themeFor(restaurant.menu_theme_key);
  const vars = useMemo(
    () =>
      themeVars(restaurant.menu_theme_key, {
        primary: restaurant.brand_primary,
        accent: restaurant.brand_accent,
      }),
    [restaurant.menu_theme_key, restaurant.brand_primary, restaurant.brand_accent],
  );

  const action = restaurant.brand_primary || theme.tokens.action;
  const label = labelFor(action);

  const upload = useCallback(
    async (file: File, slot: 'logo' | 'banner') => {
      setProblem(null);
      setBusy(slot);
      try {
        const supabase = createClient();
        const ext = (file.name.split('.').pop() || 'png').toLowerCase().replace(/[^a-z0-9]/g, '');
        // The restaurant id is the first path segment because the storage
        // policy in 0050 reads it to decide whose folder this is.
        // Date.now() defeats the CDN cache, which would otherwise keep
        // serving the old logo after a replacement.
        const path = `${restaurant.id}/${slot}-${Date.now()}.${ext}`;

        const { error } = await supabase.storage
          .from('restaurant-branding')
          .upload(path, file, { cacheControl: '31536000', upsert: true });
        if (error) throw error;

        const { data } = supabase.storage.from('restaurant-branding').getPublicUrl(path);
        onPatch(slot === 'logo' ? { logo_url: data.publicUrl } : { banner_url: data.publicUrl });
      } catch (e) {
        setProblem(e instanceof Error ? e.message : 'Upload failed.');
      } finally {
        setBusy(null);
      }
    },
    [restaurant.id, onPatch],
  );

  return (
    <section className="rounded-2xl border border-neutral-200 bg-white p-5 shadow-sm sm:p-6">
      <header className="mb-5">
        <h2 className="text-lg font-semibold text-neutral-900">Appearance</h2>
        <p className="mt-1 text-sm text-neutral-500">
          How your menu looks to a guest who has just scanned the QR code on their table.
        </p>
      </header>

      <div className="grid gap-8 lg:grid-cols-[minmax(0,1fr)_320px]">
        <div className="space-y-7">
          {/* --- theme ------------------------------------------------- */}
          <div>
            <h3 className="mb-3 text-sm font-medium text-neutral-900">Style</h3>
            <div className="grid gap-3 sm:grid-cols-3">
              {THEME_LIST.map((t) => {
                const picked = t.key === theme.key;
                return (
                  <button
                    key={t.key}
                    type="button"
                    onClick={() => onPatch({ menu_theme_key: t.key as ThemeKey })}
                    aria-pressed={picked}
                    className={`group rounded-xl border p-3 text-left transition-all duration-200 ease-out
                      hover:-translate-y-0.5 hover:shadow-md focus:outline-none focus-visible:ring-2
                      focus-visible:ring-neutral-900 focus-visible:ring-offset-2 motion-reduce:transform-none
                      ${picked
                        ? 'border-neutral-900 bg-neutral-50 shadow-sm ring-1 ring-neutral-900'
                        : 'border-neutral-200 hover:border-neutral-300'}`}
                  >
                    <span
                      className="mb-2 flex h-12 items-center gap-1.5 rounded-lg px-2.5"
                      style={{ background: t.tokens.bg, border: `1px solid ${t.tokens.border}` }}
                    >
                      <span
                        className="h-6 w-6 rounded"
                        style={{ background: t.tokens.accent }}
                        aria-hidden
                      />
                      <span className="flex-1">
                        <span className="block h-1.5 w-full rounded" style={{ background: t.tokens.border }} aria-hidden />
                        <span className="mt-1 block h-1.5 w-2/3 rounded" style={{ background: t.tokens.border }} aria-hidden />
                      </span>
                      <span
                        className="h-5 rounded px-2 text-[9px] font-semibold leading-5"
                        style={{ background: t.tokens.action, color: t.tokens.onAction }}
                      >
                        Add
                      </span>
                    </span>
                    <span className="block text-sm font-medium text-neutral-900">{t.label}</span>
                    <span className="mt-0.5 block text-xs leading-snug text-neutral-500">{t.suits}</span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* --- colours ----------------------------------------------- */}
          <div>
            <h3 className="mb-1 text-sm font-medium text-neutral-900">Colours</h3>
            <p className="mb-3 text-xs text-neutral-500">
              Leave these alone to use the style&apos;s own colours. Set them if your restaurant
              has a brand of its own.
            </p>
            <div className="flex flex-wrap items-end gap-5">
              <Swatch
                label="Buttons"
                hint="Add, place order, pay"
                value={restaurant.brand_primary}
                fallback={theme.tokens.action}
                onChange={(v) => onPatch({ brand_primary: v })}
              />
              <Swatch
                label="Highlights"
                hint="Badges, section rules"
                value={restaurant.brand_accent}
                fallback={theme.tokens.accent}
                onChange={(v) => onPatch({ brand_accent: v })}
              />
              {(restaurant.brand_primary || restaurant.brand_accent) ? (
                <button
                  type="button"
                  onClick={() => onPatch({ brand_primary: null, brand_accent: null })}
                  className="h-9 rounded-lg px-3 text-sm text-neutral-600 underline-offset-4
                             transition-colors hover:bg-neutral-100 hover:text-neutral-900"
                >
                  Use the style&apos;s colours
                </button>
              ) : null}
            </div>

            {/* The guard that matters more than the hue. */}
            {label.ratio < 4.5 ? (
              <p className="mt-3 flex items-start gap-2 rounded-lg bg-amber-50 p-3 text-xs text-amber-900
                            motion-safe:animate-[fadeIn_200ms_ease-out]">
                <span aria-hidden>⚠</span>
                <span>
                  Text on this button colour has a contrast of {label.ratio.toFixed(1)}:1, below the
                  4.5:1 that is readable in a dim dining room or bright sun. A guest may not see the
                  Add button at all. A darker shade would fix it.
                </span>
              </p>
            ) : null}
          </div>

          {/* --- images ------------------------------------------------ */}
          <div>
            <h3 className="mb-3 text-sm font-medium text-neutral-900">Logo and banner</h3>
            <div className="grid gap-4 sm:grid-cols-2">
              <Upload
                title="Logo"
                hint="Square works best. PNG with a transparent background is ideal."
                url={restaurant.logo_url}
                busy={busy === 'logo'}
                inputRef={logoInput}
                onPick={(f) => upload(f, 'logo')}
                onClear={() => onPatch({ logo_url: null })}
                aspect="aspect-square"
              />
              <Upload
                title="Welcome banner"
                hint="Wide. Shown across the top of the menu."
                url={restaurant.banner_url}
                busy={busy === 'banner'}
                inputRef={bannerInput}
                onPick={(f) => upload(f, 'banner')}
                onClear={() => onPatch({ banner_url: null })}
                aspect="aspect-[16/6]"
              />
            </div>
            {problem ? (
              <p className="mt-3 rounded-lg bg-red-50 p-3 text-xs text-red-800">{problem}</p>
            ) : null}
          </div>
        </div>

        {/* --- live preview -------------------------------------------- */}
        <aside className="lg:sticky lg:top-6 lg:self-start">
          <p className="mb-2 text-xs font-medium uppercase tracking-wide text-neutral-400">
            What a guest sees
          </p>
          <div
            className="overflow-hidden rounded-2xl border shadow-sm transition-colors duration-300"
            style={{
              ...vars,
              background: 'var(--bg)',
              borderColor: 'var(--border)',
              fontFamily: 'var(--body-font)',
            } as React.CSSProperties}
          >
            {restaurant.banner_url ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={restaurant.banner_url} alt="" className="h-20 w-full object-cover" />
            ) : (
              <div className="h-20 w-full" style={{ background: 'var(--accent)', opacity: 0.18 }} />
            )}

            <div className="p-4">
              <div className="flex items-center gap-2.5">
                {restaurant.logo_url ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={restaurant.logo_url}
                    alt=""
                    className="h-9 w-9 rounded-lg object-cover ring-1"
                    style={{ ['--tw-ring-color' as string]: 'var(--border)' }}
                  />
                ) : null}
                <div className="min-w-0">
                  <p
                    className="truncate text-base font-semibold leading-tight"
                    style={{ color: 'var(--text)', fontFamily: 'var(--heading-font)' }}
                  >
                    {restaurant.name}
                  </p>
                  <p className="truncate text-[11px]" style={{ color: 'var(--muted)' }}>
                    Table 4
                  </p>
                </div>
              </div>

              <div
                className="mt-4 flex items-center gap-3 p-3 transition-all duration-300"
                style={{
                  background: 'var(--surface)',
                  borderRadius: 'var(--radius)',
                  border: '1px solid var(--border)',
                }}
              >
                <div
                  className="h-12 w-12 shrink-0"
                  style={{ background: 'var(--border)', borderRadius: 'calc(var(--radius) - 4px)' }}
                  aria-hidden
                />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium" style={{ color: 'var(--text)' }}>
                    Butter Chicken
                  </p>
                  <p className="truncate text-[11px]" style={{ color: 'var(--muted)' }}>
                    Tomato and cashew gravy
                  </p>
                  <p className="mt-0.5 text-sm font-semibold" style={{ color: 'var(--text)' }}>
                    ₹420
                  </p>
                </div>
                <span
                  className="shrink-0 px-3 py-1.5 text-xs font-semibold transition-colors duration-300"
                  style={{
                    background: 'var(--action)',
                    color: label.colour,
                    borderRadius: 'calc(var(--radius) - 4px)',
                  }}
                >
                  Add
                </span>
              </div>
            </div>
          </div>
          <p className="mt-2 text-[11px] leading-snug text-neutral-400">
            Changes save as you make them and appear on the next scan.
          </p>
        </aside>
      </div>
    </section>
  );
}

function Swatch({
  label, hint, value, fallback, onChange,
}: {
  label: string;
  hint: string;
  value: string | null;
  fallback: string;
  onChange: (v: string) => void;
}) {
  const shown = value || fallback;
  return (
    <label className="block">
      <span className="block text-xs font-medium text-neutral-700">{label}</span>
      <span className="mb-1.5 block text-[11px] text-neutral-400">{hint}</span>
      <span className="flex items-center gap-2">
        <input
          type="color"
          value={shown}
          onChange={(e) => onChange(e.target.value)}
          className="h-9 w-12 cursor-pointer rounded-lg border border-neutral-200 bg-white p-0.5
                     transition-transform duration-150 hover:scale-105 motion-reduce:transform-none"
          aria-label={label}
        />
        <code className="text-xs tabular-nums text-neutral-500">{shown.toUpperCase()}</code>
      </span>
    </label>
  );
}

function Upload({
  title, hint, url, busy, inputRef, onPick, onClear, aspect,
}: {
  title: string;
  hint: string;
  url: string | null;
  busy: boolean;
  inputRef: React.RefObject<HTMLInputElement | null>;
  onPick: (f: File) => void;
  onClear: () => void;
  aspect: string;
}) {
  const [over, setOver] = useState(false);
  return (
    <div>
      <div className="mb-1.5 flex items-baseline justify-between gap-2">
        <span className="text-xs font-medium text-neutral-700">{title}</span>
        {url ? (
          <button
            type="button"
            onClick={onClear}
            className="text-[11px] text-neutral-400 transition-colors hover:text-red-600"
          >
            Remove
          </button>
        ) : null}
      </div>

      <button
        type="button"
        onClick={() => inputRef.current?.click()}
        onDragOver={(e) => { e.preventDefault(); setOver(true); }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => {
          e.preventDefault();
          setOver(false);
          const f = e.dataTransfer.files?.[0];
          if (f) onPick(f);
        }}
        className={`relative flex w-full items-center justify-center overflow-hidden rounded-xl border-2
          border-dashed transition-all duration-200 ${aspect}
          ${over ? 'border-neutral-900 bg-neutral-50 scale-[1.01]' : 'border-neutral-200 hover:border-neutral-300 hover:bg-neutral-50'}
          motion-reduce:transform-none`}
      >
        {url ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={url} alt="" className="h-full w-full object-cover" />
        ) : (
          <span className="px-3 text-center text-[11px] leading-snug text-neutral-400">
            Drop an image or click to choose
          </span>
        )}
        {busy ? (
          <span className="absolute inset-0 flex items-center justify-center bg-white/75 backdrop-blur-sm">
            <span className="h-5 w-5 animate-spin rounded-full border-2 border-neutral-300 border-t-neutral-900" />
          </span>
        ) : null}
      </button>

      <input
        ref={inputRef}
        type="file"
        accept="image/png,image/jpeg,image/webp,image/svg+xml"
        className="sr-only"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) onPick(f);
          e.target.value = '';
        }}
      />
      <p className="mt-1 text-[11px] leading-snug text-neutral-400">{hint}</p>
    </div>
  );
}
