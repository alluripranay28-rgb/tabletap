'use client';

import { formatPaise } from '@tabletap/shared';
import type { GuestStringKey } from '@tabletap/shared';
import { useLocale } from './locale';

export type Suggestion = {
  id: string;
  name: string;
  name_translations: Record<string, string> | null;
  description: string | null;
  description_translations: Record<string, string> | null;
  price_paise: number;
  image_url: string | null;
  diet: string | null;
  reason_key: string;
};

/** Only keys 0056 can actually return are rendered. */
const REASONS = new Set<GuestStringKey>([
  'upsellPairs',
  'upsellDrink',
  'upsellWithCurry',
  'upsellToFinish',
  'upsellPopular',
  'upsellMightLike',
]);

/**
 * Two suggestions, shown inside the review sheet above the total.
 *
 * NOT a step of its own. A sheet between "review" and "place order" would
 * stand between a guest who has decided and the thing they decided to do,
 * and the most likely outcome of that is not a larger order — it is a
 * guest who taps past it without reading, or who loses the thread of what
 * they were doing. This sits in the screen they are already on, above the
 * total, where it is read on the way to the button rather than in place
 * of it.
 *
 * Adding costs one tap and no navigation: the strip is still there
 * afterwards, the line appears in the list above, and the total moves. A
 * guest who adds by accident can see what happened and undo it in the
 * same screen, which is the difference between a suggestion and a trick.
 */
export function UpsellStrip({
  suggestions,
  inCart,
  onAdd,
}: {
  suggestions: Suggestion[];
  /** Quantities already in the cart, so an added item shows as added. */
  inCart: Record<string, number>;
  onAdd: (id: string) => void;
}) {
  const { t, own } = useLocale();

  if (!suggestions.length) return null;

  return (
    <section className="mt-4 border-t border-ink-100 pt-4">
      <h3 className="text-sm font-medium text-ink-900">{t('upsellTitle')}</h3>
      <ul className="mt-2 space-y-2">
        {suggestions.map((s) => {
          const quantity = inCart[s.id] ?? 0;
          const reason = REASONS.has(s.reason_key as GuestStringKey)
            ? t(s.reason_key as GuestStringKey)
            : null;
          return (
            <li
              key={s.id}
              className="flex items-center gap-3 rounded-xl border border-ink-150 p-2
                         transition-colors duration-200"
            >
              {s.image_url ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={s.image_url}
                  alt=""
                  loading="lazy"
                  className="size-12 shrink-0 rounded-lg object-cover"
                  onError={(event) => event.currentTarget.remove()}
                />
              ) : null}
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-x-1.5">
                  <span
                    aria-label={s.diet === 'non_veg' ? t('nonVegetarian') : t('vegetarian')}
                    className={`inline-block size-2.5 shrink-0 rounded-full ring-1 ${
                      s.diet === 'non_veg' ? 'bg-rose-500 ring-rose-600' : 'bg-emerald-500 ring-emerald-600'
                    }`}
                  />
                  <span className="text-sm font-medium leading-snug text-ink-900">
                    {own(s.name, s.name_translations)}
                  </span>
                </div>
                {reason && <p className="mt-0.5 text-xs text-ink-500">{reason}</p>}
                <p className="mt-0.5 text-xs text-ink-600">{formatPaise(s.price_paise)}</p>
              </div>
              {quantity > 0 ? (
                <span
                  className="shrink-0 rounded-lg bg-ink-100 px-3 py-1.5 text-xs font-medium text-ink-700"
                  aria-live="polite"
                >
                  {quantity}×
                </span>
              ) : (
                <button
                  type="button"
                  onClick={() => onAdd(s.id)}
                  className="shrink-0 rounded-lg px-3 py-1.5 text-xs font-medium text-white
                             transition-transform duration-150 active:scale-95
                             motion-reduce:transform-none"
                  style={{ background: 'var(--brand-accent)' }}
                >
                  {t('add')}
                </button>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
