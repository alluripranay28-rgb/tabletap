'use client';

import { useState } from 'react';
import { formatPaise } from '@tabletap/shared';
import { Sheet } from '@/components/sheet';
import { Pill } from '@/components/ui';
import { useLocale } from './locale';

type Variant = { id: string; name: string; price_paise: number; is_default: boolean; is_available: boolean };

/**
 * One dish, opened by tapping it.
 *
 * The menu row can only ever be a summary: a photo the size of a thumbnail,
 * a name, two clamped lines and a price. Everything the kitchen wrote about
 * the dish beyond that had nowhere to go, and a dish sold in two sizes had
 * nowhere at all — the guest got whichever one the owner marked default and
 * was never asked. The half-plate on the menu board simply did not exist on
 * the phone.
 *
 * So: the photo at a size worth looking at, the description unclipped, and
 * the portions as a choice rather than a fact. The quantity lives here too,
 * because having chosen a portion the next question is always how many.
 */
export function DishSheet({
  name,
  description,
  imageUrl,
  nonVeg,
  bestseller,
  recommended,
  basePaise,
  compareAtPaise,
  variants,
  onAdd,
  onClose,
}: {
  name: string;
  description: string | null;
  imageUrl: string | null;
  nonVeg: boolean;
  bestseller: boolean;
  recommended: boolean;
  basePaise: number;
  compareAtPaise: number | null;
  variants: Variant[];
  onAdd: (variantId: string | null, quantity: number) => void;
  onClose: () => void;
}) {
  const { t } = useLocale();
  const choices = variants.filter((v) => v.is_available);
  // Pre-selected, never blank. A guest who taps Add without noticing the
  // portions should still get the dish the menu row quoted them.
  const [variantId, setVariantId] = useState<string | null>(
    choices.length > 1 ? (choices.find((v) => v.is_default) ?? choices[0])?.id ?? null : null,
  );
  const [quantity, setQuantity] = useState(1);

  const chosen = choices.find((v) => v.id === variantId);
  const unit = chosen ? chosen.price_paise : basePaise;

  return (
    <Sheet
      title={name}
      closeLabel={t('back')}
      onClose={onClose}
      action={
        <button
          type="button"
          onClick={() => onAdd(variantId, quantity)}
          className="pressable rounded-lg font-semibold"
          style={{ background: 'var(--action)', color: 'var(--on-action)' }}
        >
          {t('add')} · {formatPaise(unit * quantity)}
        </button>
      }
    >
      {imageUrl && (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={imageUrl}
          alt=""
          className="max-h-[220px] w-full rounded-xl object-cover"
        />
      )}

      <div className="flex flex-wrap items-center gap-1.5">
        <span
          aria-label={nonVeg ? t('nonVegetarian') : t('vegetarian')}
          className={`inline-flex size-3.5 items-center justify-center rounded-[3px] border ${
            nonVeg ? 'border-err' : 'border-ok'
          }`}
        >
          <span className={`size-1.5 rounded-full ${nonVeg ? 'bg-err' : 'bg-ok'}`} />
        </span>
        {bestseller && <Pill tone="badge">{t('bestseller')}</Pill>}
        {recommended && <Pill tone="info">{t('recommended')}</Pill>}
      </div>

      {description && <p className="text-sm text-ink-600">{description}</p>}

      <p className="text-[20px] font-semibold tabular text-ink-900">
        {formatPaise(unit)}
        {compareAtPaise && !chosen && (
          <span className="ml-1.5 text-sm font-normal text-ink-400 line-through">
            {formatPaise(compareAtPaise)}
          </span>
        )}
      </p>

      {choices.length > 1 && (
        <div>
          <p className="mb-1.5 text-sm text-ink-500">{t('choosePortion')}</p>
          <div role="radiogroup" aria-label={t('choosePortion')} className="grid gap-2">
            {choices.map((v) => {
              const on = v.id === variantId;
              return (
                <button
                  key={v.id}
                  type="button"
                  role="radio"
                  aria-checked={on}
                  onClick={() => setVariantId(v.id)}
                  className={`flex items-center justify-between gap-3 rounded-xl border px-3 text-left text-sm ${
                    on ? 'border-ink-900 ring-1 ring-ink-900' : 'border-ink-200'
                  }`}
                >
                  <span className="font-medium text-ink-900">{v.name}</span>
                  <span className="tabular text-ink-700">{formatPaise(v.price_paise)}</span>
                </button>
              );
            })}
          </div>
        </div>
      )}

      <div className="flex items-center gap-3">
        <span className="text-sm text-ink-500">{t('howMany')}</span>
        <div className="ml-auto flex items-center gap-2 rounded-lg ring-1 ring-ink-300">
          <button
            type="button"
            aria-label={t('oneFewer')}
            onClick={() => setQuantity((q) => Math.max(1, q - 1))}
            className="px-3 text-ink-700"
          >
            −
          </button>
          <span className="min-w-5 text-center text-sm font-semibold tabular text-ink-900">{quantity}</span>
          <button
            type="button"
            aria-label={t('oneMore')}
            onClick={() => setQuantity((q) => Math.min(30, q + 1))}
            className="px-3 text-ink-700"
          >
            +
          </button>
        </div>
      </div>
    </Sheet>
  );
}
