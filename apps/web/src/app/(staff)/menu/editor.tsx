'use client';

import { useCallback, useMemo, useState } from 'react';
import { formatPaise, parseRupeesToPaise } from '@tabletap/shared';
import { createClient } from '@/lib/supabase/client';
import { Card, EmptyState, Money, Pill } from '@/components/ui';
import { DIETS, type Category, type Item, type Variant } from './types';
import { TranslationFields } from './translations';

type Props = {
  initialCategories: Category[];
  initialItems: Item[];
  initialVariants: Variant[];
  restaurantId: string;
  branchId: string | null;
};

/**
 * Two panes: categories down the left, the selected category's items on the
 * right. A kitchen's menu is a list of lists, and anything cleverer gets in
 * the way of the thing this screen is actually for — fixing a price before
 * service starts.
 *
 * Nothing here is drag-and-drop. `sort_order` is a number the user types,
 * because a manager setting up a menu on a phone with one hand cannot drag,
 * and because a number that is visible is a number that can be corrected.
 */
export function MenuEditor({
  initialCategories,
  initialItems,
  initialVariants,
  restaurantId,
  branchId,
}: Props) {
  const supabase = useMemo(() => createClient(), []);
  const [categories, setCategories] = useState(initialCategories);
  const [items, setItems] = useState(initialItems);
  const [variants, setVariants] = useState(initialVariants);
  const [selected, setSelected] = useState<string | null>(initialCategories[0]?.id ?? null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    const [c, i, v] = await Promise.all([
      supabase.from('menu_categories').select('*').order('sort_order').order('name'),
      supabase.from('menu_items').select('*').order('sort_order').order('name'),
      supabase.from('menu_item_variants').select('*').order('sort_order').order('name'),
    ]);
    if (c.data) setCategories(c.data as Category[]);
    if (i.data) setItems(i.data as Item[]);
    if (v.data) setVariants(v.data as Variant[]);
  }, [supabase]);

  /**
   * One place for every write, so that a failure says what failed rather than
   * leaving the screen showing something the database refused. The screen is
   * reloaded from the database afterwards instead of being patched locally:
   * a trigger or a default may have changed more than the row we sent.
   */
  const write = useCallback(
    async (label: string, run: () => PromiseLike<{ error: { message: string } | null }>) => {
      setBusy(label);
      setError(null);
      const { error: failure } = await run();
      if (failure) {
        setError(
          failure.message.includes('row-level security')
            ? 'Your account is not allowed to change the menu for this branch.'
            : failure.message,
        );
      } else {
        await refresh();
      }
      setBusy(null);
    },
    [refresh],
  );

  const shown = items.filter((i) => i.category_id === selected);
  const current = categories.find((c) => c.id === selected) ?? null;

  return (
    <div className="space-y-4">
      <header className="flex flex-wrap items-baseline justify-between gap-2">
        <h1 className="text-xl font-semibold">Menu</h1>
        <p className="text-sm text-neutral-500">
          {categories.length} categories · {items.length} items ·{' '}
          {items.filter((i) => !i.is_available).length} sold out
        </p>
      </header>

      {error ? (
        <p role="alert" className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">
          {error}
        </p>
      ) : null}

      <div className="grid gap-4 lg:grid-cols-[18rem_1fr]">
        <CategoryList
          categories={categories}
          items={items}
          selected={selected}
          busy={busy}
          onSelect={setSelected}
          onAdd={(name, sortOrder) =>
            write('add-category', () =>
              supabase
                .from('menu_categories')
                .insert({ restaurant_id: restaurantId, branch_id: branchId, name, sort_order: sortOrder }),
            )
          }
          onPatch={(id, patch) =>
            write(`category:${id}`, () => supabase.from('menu_categories').update(patch).eq('id', id))
          }
        />

        <section className="space-y-3">
          {current ? (
            <CategoryHeader
              category={current}
              busy={busy}
              onPatch={(patch) =>
                write(`category:${current.id}`, () =>
                  supabase.from('menu_categories').update(patch).eq('id', current.id),
                )
              }
            />
          ) : null}

          {current ? (
            <NewItem
              busy={busy === 'add-item'}
              onAdd={(draft) =>
                write('add-item', () =>
                  supabase.from('menu_items').insert({
                    ...draft,
                    restaurant_id: restaurantId,
                    branch_id: branchId,
                    category_id: current.id,
                  }),
                )
              }
            />
          ) : null}

          {shown.length === 0 ? (
            <EmptyState
              title={current ? 'No items in this category' : 'No categories yet'}
              body={
                current
                  ? 'Add the first one above.'
                  : 'Start with a category — Starters, Mains, Drinks — then add items to it.'
              }
            />
          ) : (
            shown.map((item) => (
              <ItemRow
                key={item.id}
                item={item}
                variants={variants.filter((v) => v.item_id === item.id)}
                busy={busy}
                onPatch={(patch) =>
                  write(`item:${item.id}`, () =>
                    supabase.from('menu_items').update(patch).eq('id', item.id),
                  )
                }
                onAddVariant={(name, pricePaise) =>
                  write(`variant:${item.id}`, () =>
                    supabase.from('menu_item_variants').insert({
                      restaurant_id: restaurantId,
                      item_id: item.id,
                      name,
                      price_paise: pricePaise,
                    }),
                  )
                }
                onPatchVariant={(variantId, patch) =>
                  write(`variant:${variantId}`, () =>
                    supabase.from('menu_item_variants').update(patch).eq('id', variantId),
                  )
                }
              />
            ))
          )}
        </section>
      </div>
    </div>
  );
}

function CategoryList({
  categories,
  items,
  selected,
  busy,
  onSelect,
  onAdd,
  onPatch,
}: {
  categories: Category[];
  items: Item[];
  selected: string | null;
  busy: string | null;
  onSelect: (id: string) => void;
  onAdd: (name: string, sortOrder: number) => void;
  onPatch: (id: string, patch: Partial<Category>) => void;
}) {
  const [name, setName] = useState('');

  return (
    <Card title="Categories">
      <ul className="space-y-1">
        {categories.map((c) => {
          const count = items.filter((i) => i.category_id === c.id).length;
          return (
            <li key={c.id}>
              <button
                type="button"
                onClick={() => onSelect(c.id)}
                className={`flex w-full items-center justify-between rounded-md px-2 py-1.5 text-left text-sm ${
                  selected === c.id ? 'bg-neutral-900 text-white' : 'hover:bg-neutral-100'
                }`}
              >
                <span className="truncate">
                  {c.name}
                  {c.is_paused ? ' · paused' : ''}
                  {!c.is_active ? ' · hidden' : ''}
                </span>
                <span className={selected === c.id ? 'text-neutral-300' : 'text-neutral-400'}>
                  {count}
                </span>
              </button>
            </li>
          );
        })}
      </ul>

      <form
        className="mt-3 flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          const trimmed = name.trim();
          if (!trimmed) return;
          // New categories go to the end, 10 apart, so one can be slipped
          // between two later without renumbering the lot.
          const last = categories.at(-1)?.sort_order ?? 0;
          onAdd(trimmed, last + 10);
          setName('');
        }}
      >
        <input
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="New category"
          className="min-w-0 flex-1 rounded-md border border-neutral-300 px-2 py-1.5 text-sm"
        />
        <button
          type="submit"
          disabled={busy === 'add-category' || !name.trim()}
          className="rounded-md bg-neutral-900 px-3 py-1.5 text-sm text-white disabled:opacity-40"
        >
          Add
        </button>
      </form>

      {selected ? (
        <button
          type="button"
          onClick={() => {
            const c = categories.find((x) => x.id === selected);
            if (c) onPatch(c.id, { is_active: !c.is_active });
          }}
          className="mt-2 w-full rounded-md border border-neutral-300 px-2 py-1.5 text-xs text-neutral-700"
        >
          {categories.find((c) => c.id === selected)?.is_active
            ? 'Hide this category from guests'
            : 'Show this category to guests'}
        </button>
      ) : null}
    </Card>
  );
}

/**
 * Pausing a category is the lunchtime control: the kitchen has run out of
 * everything in it, and it should disappear from the guest's menu now and
 * come back later without anyone re-typing it.
 */
function CategoryHeader({
  category,
  busy,
  onPatch,
}: {
  category: Category;
  busy: string | null;
  onPatch: (patch: Partial<Category>) => void;
}) {
  const [reason, setReason] = useState('');
  const working = busy === `category:${category.id}`;

  return (
    <Card title={category.name}>
      <div className="flex flex-wrap items-center gap-2">
        {category.is_paused ? (
          <>
            <Pill tone="warn">Paused{category.paused_reason ? ` · ${category.paused_reason}` : ''}</Pill>
            <button
              type="button"
              disabled={working}
              onClick={() => onPatch({ is_paused: false, paused_reason: null })}
              className="rounded-md bg-neutral-900 px-3 py-1.5 text-sm text-white disabled:opacity-40"
            >
              Resume
            </button>
          </>
        ) : (
          <form
            className="flex flex-1 flex-wrap gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              onPatch({ is_paused: true, paused_reason: reason.trim() || null });
              setReason('');
            }}
          >
            <input
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="Pause reason, e.g. tandoor is down"
              className="min-w-0 flex-1 rounded-md border border-neutral-300 px-2 py-1.5 text-sm"
            />
            <button
              type="submit"
              disabled={working}
              className="rounded-md border border-neutral-300 px-3 py-1.5 text-sm disabled:opacity-40"
            >
              Pause category
            </button>
          </form>
        )}
      </div>
    </Card>
  );
}

function NewItem({ busy, onAdd }: { busy: boolean; onAdd: (draft: Record<string, unknown>) => void }) {
  const [name, setName] = useState('');
  const [price, setPrice] = useState('');
  const [diet, setDiet] = useState<Item['diet']>('veg');
  const [problem, setProblem] = useState<string | null>(null);

  return (
    <form
      className="flex flex-wrap items-end gap-2 rounded-lg border border-neutral-200 p-3"
      onSubmit={(e) => {
        e.preventDefault();
        const paise = parseRupeesToPaise(price);
        if (paise === null) {
          setProblem('Enter a price like 250 or 249.50');
          return;
        }
        if (!name.trim()) {
          setProblem('Give the item a name');
          return;
        }
        setProblem(null);
        onAdd({ name: name.trim(), base_price_paise: paise, diet });
        setName('');
        setPrice('');
      }}
    >
      <label className="flex-1">
        <span className="mb-1 block text-xs text-neutral-500">Item</span>
        <input
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="Paneer Tikka"
          className="w-full rounded-md border border-neutral-300 px-2 py-1.5 text-sm"
        />
      </label>
      <label className="w-28">
        <span className="mb-1 block text-xs text-neutral-500">Price ₹</span>
        <input
          value={price}
          onChange={(e) => setPrice(e.target.value)}
          inputMode="decimal"
          placeholder="250"
          className="w-full rounded-md border border-neutral-300 px-2 py-1.5 text-sm"
        />
      </label>
      <label className="w-32">
        <span className="mb-1 block text-xs text-neutral-500">Diet</span>
        <select
          value={diet}
          onChange={(e) => setDiet(e.target.value as Item['diet'])}
          className="w-full rounded-md border border-neutral-300 px-2 py-1.5 text-sm"
        >
          {DIETS.map((d) => (
            <option key={d.value} value={d.value}>
              {d.label}
            </option>
          ))}
        </select>
      </label>
      <button
        type="submit"
        disabled={busy}
        className="rounded-md bg-neutral-900 px-3 py-1.5 text-sm text-white disabled:opacity-40"
      >
        Add item
      </button>
      {problem ? <p className="w-full text-xs text-red-600">{problem}</p> : null}
    </form>
  );
}

function ItemRow({
  item,
  variants,
  busy,
  onPatch,
  onAddVariant,
  onPatchVariant,
}: {
  item: Item;
  variants: Variant[];
  busy: string | null;
  onPatch: (patch: Partial<Item>) => void;
  onAddVariant: (name: string, pricePaise: number) => void;
  onPatchVariant: (id: string, patch: Partial<Variant>) => void;
}) {
  const [open, setOpen] = useState(false);
  const [price, setPrice] = useState(formatPaise(item.base_price_paise, { symbol: false }));
  const [soldOutReason, setSoldOutReason] = useState('');
  const [variantName, setVariantName] = useState('');
  const [variantPrice, setVariantPrice] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const working = busy === `item:${item.id}`;

  return (
    <div className="rounded-lg border border-neutral-200">
      <div className="flex flex-wrap items-center gap-3 p-3">
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          className="min-w-0 flex-1 text-left"
          aria-expanded={open}
        >
          <span className="font-medium">{item.name}</span>
          <span className="ml-2 text-sm text-neutral-500">
            <Money paise={item.base_price_paise} />
          </span>
          {variants.length > 0 ? (
            <span className="ml-2 text-xs text-neutral-400">
              {variants.length} size{variants.length === 1 ? '' : 's'}
            </span>
          ) : null}
        </button>

        {!item.is_active ? <Pill tone="neutral">Hidden</Pill> : null}
        {item.is_bestseller ? <Pill tone="success">Bestseller</Pill> : null}

        {item.is_available ? (
          <button
            type="button"
            disabled={working}
            onClick={() => onPatch({ is_available: false, unavailable_reason: soldOutReason.trim() || null })}
            className="rounded-md border border-neutral-300 px-3 py-1.5 text-sm disabled:opacity-40"
          >
            Mark sold out
          </button>
        ) : (
          <>
            <Pill tone="warn">
              Sold out{item.unavailable_reason ? ` · ${item.unavailable_reason}` : ''}
            </Pill>
            <button
              type="button"
              disabled={working}
              onClick={() => onPatch({ is_available: true, unavailable_reason: null, unavailable_until: null })}
              className="rounded-md bg-neutral-900 px-3 py-1.5 text-sm text-white disabled:opacity-40"
            >
              Back on
            </button>
          </>
        )}
      </div>

      {open ? (
        <div className="space-y-3 border-t border-neutral-200 p-3">
          <div className="flex flex-wrap items-end gap-2">
            <label className="w-32">
              <span className="mb-1 block text-xs text-neutral-500">Price ₹</span>
              <input
                value={price}
                onChange={(e) => setPrice(e.target.value)}
                inputMode="decimal"
                className="w-full rounded-md border border-neutral-300 px-2 py-1.5 text-sm"
              />
            </label>
            <button
              type="button"
              disabled={working}
              onClick={() => {
                const paise = parseRupeesToPaise(price);
                if (paise === null) {
                  setProblem('Enter a price like 250 or 249.50');
                  return;
                }
                setProblem(null);
                onPatch({ base_price_paise: paise });
              }}
              className="rounded-md bg-neutral-900 px-3 py-1.5 text-sm text-white disabled:opacity-40"
            >
              Save price
            </button>

            <label className="w-28">
              <span className="mb-1 block text-xs text-neutral-500">Prep (min)</span>
              <input
                type="number"
                min={0}
                max={240}
                defaultValue={item.prep_minutes}
                onBlur={(e) => {
                  const next = Number(e.target.value);
                  if (Number.isFinite(next) && next !== item.prep_minutes) {
                    onPatch({ prep_minutes: next });
                  }
                }}
                className="w-full rounded-md border border-neutral-300 px-2 py-1.5 text-sm"
              />
            </label>

            <label className="w-28">
              <span className="mb-1 block text-xs text-neutral-500">Order</span>
              <input
                type="number"
                defaultValue={item.sort_order}
                onBlur={(e) => {
                  const next = Number(e.target.value);
                  if (Number.isFinite(next) && next !== item.sort_order) {
                    onPatch({ sort_order: next });
                  }
                }}
                className="w-full rounded-md border border-neutral-300 px-2 py-1.5 text-sm"
              />
            </label>
          </div>

          {problem ? <p className="text-xs text-red-600">{problem}</p> : null}

          <div className="flex flex-wrap gap-2">
            {(
              [
                ['is_active', item.is_active, 'On the menu', 'Hidden'],
                ['is_recommended', item.is_recommended, 'Recommended', 'Not recommended'],
                ['is_bestseller', item.is_bestseller, 'Bestseller', 'Not a bestseller'],
              ] as const
            ).map(([key, value, on, off]) => (
              <button
                key={key}
                type="button"
                disabled={working}
                onClick={() => onPatch({ [key]: !value } as Partial<Item>)}
                className={`rounded-md px-3 py-1.5 text-xs ${
                  value ? 'bg-neutral-900 text-white' : 'border border-neutral-300 text-neutral-600'
                }`}
              >
                {value ? on : off}
              </button>
            ))}
          </div>

          {!item.is_available ? (
            <label className="block">
              <span className="mb-1 block text-xs text-neutral-500">
                Reason shown next to it (optional)
              </span>
              <input
                value={soldOutReason}
                onChange={(e) => setSoldOutReason(e.target.value)}
                placeholder="Fish did not arrive today"
                className="w-full rounded-md border border-neutral-300 px-2 py-1.5 text-sm"
              />
            </label>
          ) : null}

          <TranslationFields
            name={item.name}
            description={item.short_description}
            nameTranslations={item.name_translations}
            descriptionTranslations={item.description_translations}
            busy={working}
            onPatch={onPatch}
          />

          <div>
            <p className="mb-1 text-xs font-medium text-neutral-500">Sizes and portions</p>
            {variants.length === 0 ? (
              <p className="text-xs text-neutral-400">
                None — guests order this at its base price.
              </p>
            ) : (
              <ul className="mb-2 space-y-1">
                {variants.map((v) => (
                  <li key={v.id} className="flex items-center gap-2 text-sm">
                    <span className="flex-1">
                      {v.name} · <Money paise={v.price_paise} />
                      {v.is_default ? ' · default' : ''}
                    </span>
                    <button
                      type="button"
                      onClick={() => onPatchVariant(v.id, { is_available: !v.is_available })}
                      className="rounded-md border border-neutral-300 px-2 py-1 text-xs"
                    >
                      {v.is_available ? 'Sold out' : 'Back on'}
                    </button>
                  </li>
                ))}
              </ul>
            )}

            <form
              className="flex flex-wrap gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                const paise = parseRupeesToPaise(variantPrice);
                if (paise === null || !variantName.trim()) {
                  setProblem('A size needs a name and a price like 250');
                  return;
                }
                setProblem(null);
                onAddVariant(variantName.trim(), paise);
                setVariantName('');
                setVariantPrice('');
              }}
            >
              <input
                value={variantName}
                onChange={(e) => setVariantName(e.target.value)}
                placeholder="Half plate"
                className="min-w-0 flex-1 rounded-md border border-neutral-300 px-2 py-1.5 text-sm"
              />
              <input
                value={variantPrice}
                onChange={(e) => setVariantPrice(e.target.value)}
                inputMode="decimal"
                placeholder="₹"
                className="w-24 rounded-md border border-neutral-300 px-2 py-1.5 text-sm"
              />
              <button
                type="submit"
                className="rounded-md border border-neutral-300 px-3 py-1.5 text-sm"
              >
                Add size
              </button>
            </form>
          </div>
        </div>
      ) : null}
    </div>
  );
}
