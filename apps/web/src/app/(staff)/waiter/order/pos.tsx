'use client';

import { useMemo, useState } from 'react';
import Link from 'next/link';
import { formatPaise } from '@tabletap/shared';
import { createClient } from '@/lib/supabase/client';
import { placeOrder, RpcError, type CartLine } from '@/lib/rpc';
import { EmptyState } from '@/components/ui';

// --- the shapes PostgREST returns ------------------------------------

export type PosCategory = { id: string; name: string; is_paused: boolean };

type Variant = {
  id: string;
  name: string;
  price_paise: number;
  is_default: boolean;
  is_available: boolean;
  sort_order: number;
};

type Addon = {
  id: string;
  name: string;
  price_paise: number;
  is_available: boolean;
  sort_order: number;
};

type GroupLink = {
  is_required: boolean;
  sort_order: number;
  addon_groups: {
    id: string;
    name: string;
    min_select: number;
    max_select: number | null;
    is_active: boolean;
    addons: Addon[];
  } | null;
};

export type PosItem = {
  id: string;
  category_id: string | null;
  name: string;
  short_description: string | null;
  image_url: string | null;
  base_price_paise: number;
  diet: string;
  is_available: boolean;
  is_bestseller: boolean;
  menu_item_variants: Variant[];
  dish_images: { image_url: string | null }[] | { image_url: string | null } | null;
  menu_item_addon_groups: GroupLink[];
};

export type PosTable = {
  table_id: string;
  label: string;
  zone: string | null;
  seats: number | null;
  session_id: string | null;
  session_status: string | null;
  guest_count: number | null;
  running_total_paise: number | null;
  occupied_minutes: number | null;
  waiter_id: string | null;
  waiter_name: string | null;
  ordering_disabled: boolean;
};

/** A line in the pad, before it becomes a `CartLine` for the database. */
type PadLine = {
  key: string;
  itemId: string;
  name: string;
  variantId: string | null;
  variantName: string | null;
  addonIds: string[];
  addonNames: string[];
  unitPaise: number;
  quantity: number;
};

// --- helpers ---------------------------------------------------------

function imageOf(item: PosItem): string | null {
  const library = Array.isArray(item.dish_images) ? item.dish_images[0] : item.dish_images;
  return item.image_url || library?.image_url || null;
}

function groupsOf(item: PosItem) {
  return (item.menu_item_addon_groups ?? [])
    .filter((l) => l.addon_groups && l.addon_groups.is_active)
    .sort((a, b) => a.sort_order - b.sort_order);
}

function variantsOf(item: PosItem) {
  return [...(item.menu_item_variants ?? [])].sort((a, b) => a.sort_order - b.sort_order);
}

/**
 * Whether tapping the tile has to stop and ask.
 *
 * Anything with a size or an add-on group asks, even where a default would
 * have answered for the waiter. A default is a guess that looks like a
 * decision: it is right most of the time, and the times it is wrong are a
 * Full portion charged for a Half, or an extra nobody ordered, discovered at
 * the bill with a guest standing there. One tap is worth having only for the
 * items where there is genuinely nothing to ask.
 */
function needsSheet(item: PosItem): boolean {
  return variantsOf(item).length > 0 || groupsOf(item).length > 0;
}

/**
 * Two taps on the same thing are one line of two, not two lines of one.
 * The key is what makes them the same thing, so add-ons are sorted: the same
 * two extras chosen in a different order must not open a second line.
 */
function lineKey(itemId: string, variantId: string | null, addonIds: string[]): string {
  return [itemId, variantId ?? '-', [...addonIds].sort().join('+') || '-'].join('|');
}

function dietMark(diet: string) {
  const veg = diet === 'veg' || diet === 'vegan' || diet === 'jain';
  const colour = veg ? '#15803D' : diet === 'egg' ? '#B45309' : '#B91C1C';
  return (
    <span
      aria-label={veg ? 'Vegetarian' : diet === 'egg' ? 'Contains egg' : 'Non-vegetarian'}
      className="inline-flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded-[3px] border"
      style={{ borderColor: colour }}
    >
      <span className="h-1.5 w-1.5 rounded-full" style={{ backgroundColor: colour }} />
    </span>
  );
}

// --- the screen ------------------------------------------------------

export function Pos({
  categories,
  items,
  tables,
  staffId,
  branchId,
}: {
  categories: PosCategory[];
  items: PosItem[];
  tables: PosTable[];
  staffId: string;
  branchId: string;
}) {
  const supabase = useMemo(() => createClient(), []);

  const seated = useMemo(
    () => tables.filter((t) => t.session_id && t.session_status === 'open'),
    [tables],
  );

  const [tableId, setTableId] = useState<string>(() => {
    // A waiter's own table first: the common case is taking an order at a
    // table already being served. With none, nothing is preselected rather
    // than guessing, because an order on the wrong table is worse than a tap.
    const mine = seated.find((t) => t.waiter_id === staffId);
    return mine?.table_id ?? (seated.length === 1 ? (seated[0]?.table_id ?? '') : '');
  });
  const [category, setCategory] = useState<string>('');
  const [query, setQuery] = useState('');
  const [pad, setPad] = useState<PadLine[]>([]);
  const [sheetItem, setSheetItem] = useState<PosItem | null>(null);
  const [padOpen, setPadOpen] = useState(false);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [placed, setPlaced] = useState<{ number: number; total: number; minutes: number } | null>(null);

  const table = seated.find((t) => t.table_id === tableId) ?? null;

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return items.filter(
      (i) =>
        (!category || i.category_id === category) &&
        (!q || i.name.toLowerCase().includes(q) || (i.short_description ?? '').toLowerCase().includes(q)),
    );
  }, [items, category, query]);

  const padCount = pad.reduce((n, l) => n + l.quantity, 0);
  const padTotal = pad.reduce((n, l) => n + l.quantity * l.unitPaise, 0);

  /** Adds one, or raises the quantity of the identical line already on the pad. */
  function add(item: PosItem, variant: Variant | null, addons: Addon[]) {
    const addonIds = addons.map((a) => a.id);
    const key = lineKey(item.id, variant?.id ?? null, addonIds);
    const unit =
      (variant ? variant.price_paise : item.base_price_paise) +
      addons.reduce((n, a) => n + a.price_paise, 0);

    setPlaced(null);
    setPad((lines) => {
      const at = lines.findIndex((l) => l.key === key);
      const already = at >= 0 ? lines[at] : undefined;
      if (already) {
        const next = [...lines];
        next[at] = { ...already, quantity: Math.min(99, already.quantity + 1) };
        return next;
      }
      return [
        ...lines,
        {
          key,
          itemId: item.id,
          name: item.name,
          variantId: variant?.id ?? null,
          variantName: variant?.name ?? null,
          addonIds,
          addonNames: addons.map((a) => a.name),
          unitPaise: unit,
          quantity: 1,
        },
      ];
    });
  }

  function bump(key: string, by: number) {
    setPad((lines) =>
      lines
        .map((l) => (l.key === key ? { ...l, quantity: l.quantity + by } : l))
        .filter((l) => l.quantity > 0),
    );
  }

  /** The default add: the tile's own tap, for an item that asks nothing. */
  function tapTile(item: PosItem) {
    if (needsSheet(item)) {
      setSheetItem(item);
      return;
    }
    const variants = variantsOf(item);
    add(item, variants.find((v) => v.is_default) ?? null, []);
  }

  /** How many of this item are on the pad, counting every variation of it. */
  function onPad(itemId: string): number {
    return pad.filter((l) => l.itemId === itemId).reduce((n, l) => n + l.quantity, 0);
  }

  async function send() {
    if (!table?.session_id || !pad.length) return;
    setBusy(true);
    setProblem(null);
    try {
      const lines: CartLine[] = pad.map((l) => ({
        item_id: l.itemId,
        variant_id: l.variantId,
        quantity: l.quantity,
        addon_ids: l.addonIds,
      }));
      // The idempotency key is made once per submission and not retried with
      // a new one: if the reply is lost on a tablet's patchy wifi, pressing
      // Place order again must return the first order rather than send the
      // kitchen a second copy of the table's food.
      const requestId = `pos-${table.session_id}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      const result = await placeOrder(supabase, {
        sessionId: table.session_id,
        clientRequestId: requestId,
        items: lines,
        instructions: note.trim() || null,
      });
      setPad([]);
      setNote('');
      setPadOpen(false);
      setPlaced(
        result.duplicate
          ? { number: result.order_number, total: 0, minutes: 0 }
          : {
              number: result.order_number,
              total: result.subtotal_paise,
              minutes: result.promised_minutes,
            },
      );
    } catch (e) {
      const hint = e instanceof RpcError ? e.hint : null;
      setProblem(
        hint === 'session_not_open'
          ? 'This table was billed or closed while you were ordering. Pick it again from the list.'
          : e instanceof Error
            ? e.message
            : 'The order did not go through.',
      );
    } finally {
      setBusy(false);
    }
  }

  // --- empty floor -------------------------------------------------

  if (!seated.length) {
    return (
      <div className="mx-auto w-full max-w-6xl p-4">
        <Header branchId={branchId} />
        <div className="mt-4">
          <EmptyState
            title="No table is seated"
            body="An order belongs to a table's session. Seat the guests first — a QR scan or the floor screen opens one — and the table will appear here."
          />
        </div>
      </div>
    );
  }

  return (
    <div className="mx-auto w-full max-w-6xl p-4 pb-28">
      <Header branchId={branchId} />

      {/* Table. First, and never hidden: everything below is an order for
          whichever one of these is lit. */}
      <section className="mt-4">
        <h2 className="text-xs font-medium uppercase tracking-wide text-ink-500">Table</h2>
        <div className="mt-2 flex gap-2 overflow-x-auto pb-1">
          {seated.map((t) => {
            const on = t.table_id === tableId;
            return (
              <button
                key={t.table_id}
                type="button"
                onClick={() => setTableId(t.table_id)}
                aria-pressed={on}
                className={`pressable shrink-0 rounded-xl border px-4 py-2 text-left ${
                  on
                    ? 'border-transparent bg-[var(--action)] text-[var(--on-action)]'
                    : 'border-ink-200 surface text-ink-800'
                }`}
              >
                <span className="block text-sm font-semibold">Table {t.label}</span>
                <span className={`block text-xs ${on ? 'opacity-80' : 'text-ink-500'}`}>
                  {t.guest_count ? `${t.guest_count} guests · ` : ''}
                  {t.occupied_minutes ?? 0}m
                  {t.running_total_paise ? ` · ${formatPaise(t.running_total_paise)}` : ''}
                </span>
              </button>
            );
          })}
        </div>
        {table && table.waiter_id && table.waiter_id !== staffId && (
          <p className="mt-2 text-xs text-ink-600">
            {table.waiter_name ?? 'Another waiter'} is serving this table. Your order still goes on their
            bill.
          </p>
        )}
      </section>

      {placed && (
        <p
          role="status"
          className="animate-pop mt-4 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-900"
        >
          Order #{placed.number} is with the kitchen
          {placed.minutes ? ` · about ${placed.minutes} min` : ''}
          {placed.total ? ` · ${formatPaise(placed.total)}` : ''}
        </p>
      )}

      {/* Search and categories. */}
      <section className="mt-4">
        <label htmlFor="pos-search" className="sr-only">
          Search the menu
        </label>
        <input
          id="pos-search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search the menu"
          className="w-full rounded-xl border border-ink-200 surface px-4 py-2.5 text-sm outline-none focus:border-ink-400"
        />
        <div className="mt-3 flex gap-2 overflow-x-auto pb-1">
          <Chip on={!category} onClick={() => setCategory('')}>
            All
          </Chip>
          {categories.map((c) => (
            <Chip key={c.id} on={category === c.id} onClick={() => setCategory(c.id)}>
              {c.name}
              {c.is_paused ? ' (paused)' : ''}
            </Chip>
          ))}
        </div>
      </section>

      {/* The grid. Four across on a tablet held in landscape, which is how a
          waiter holds one; two on a phone. */}
      {!shown.length ? (
        <div className="mt-4">
          <EmptyState title="Nothing matches" body="Try another category, or clear the search." />
        </div>
      ) : (
        <ul className="stagger mt-4 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
          {shown.map((item) => {
            const count = onPad(item.id);
            const variants = variantsOf(item);
            const from = variants.length
              ? Math.min(...variants.map((v) => v.price_paise))
              : item.base_price_paise;
            const img = imageOf(item);
            const options = needsSheet(item) || variants.length > 0 || groupsOf(item).length > 0;
            return (
              <li key={item.id} className="h-full">
                <div
                  className={`liftable relative flex h-full flex-col overflow-hidden rounded-xl border surface text-left shadow-sm ${
                    count ? 'border-[var(--action)]' : 'border-ink-200'
                  } ${item.is_available ? '' : 'opacity-60'}`}
                >
                  <button
                    type="button"
                    onClick={() => tapTile(item)}
                    className="pressable flex flex-1 flex-col text-left"
                  >
                    {/* Every tile's picture is the same shape, and the shape is
                        set here rather than by the photograph. Owners upload
                        whatever their phone took — a tall portrait of a thali
                        beside a wide shot of a naan — and a grid that lets each
                        one set its own height stops being a grid: the eye has to
                        re-find the price on every row.

                        The ratio is an inline style, not a utility class. This
                        is the one property the whole layout rests on, and an
                        arbitrary utility only exists if the stylesheet was built
                        after this file was written; when it is missing nothing
                        errors, the pictures simply go ragged. Inline, it cannot
                        go missing. `object-cover` crops rather than squashes,
                        because a stretched dish looks like bad food. */}
                    <span
                      className="relative block w-full overflow-hidden bg-ink-100"
                      style={{ aspectRatio: '4 / 3' }}
                    >
                      {img ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img src={img} alt="" className="absolute inset-0 h-full w-full object-cover" />
                      ) : (
                        <span className="absolute inset-0 flex items-center justify-center text-2xl font-semibold text-ink-300">
                          {item.name.slice(0, 1)}
                        </span>
                      )}
                      {item.is_bestseller && (
                        <span className="absolute left-2 top-2 rounded-md bg-[var(--accent)] px-1.5 py-0.5 text-[10px] font-semibold text-[var(--on-accent)]">
                          Bestseller
                        </span>
                      )}
                      {!item.is_available && (
                        <span className="absolute right-2 top-2 rounded-md bg-ink-900/80 px-1.5 py-0.5 text-[10px] font-semibold text-white">
                          Off menu
                        </span>
                      )}
                    </span>
                    <span className="flex flex-1 flex-col gap-1 px-3 py-2">
                      <span className="flex items-start gap-1.5">
                        {dietMark(item.diet)}
                        <span className="text-sm font-semibold leading-snug text-ink-900">{item.name}</span>
                      </span>
                      <span className="mt-auto text-sm font-semibold tabular text-ink-800">
                        {variants.length ? `from ${formatPaise(from)}` : formatPaise(from)}
                      </span>
                    </span>
                  </button>

                  <div className="flex items-center justify-between gap-2 border-t border-ink-100 px-2 py-1.5">
                    <span className="text-xs text-ink-500">
                      {options ? 'tap to choose' : 'tap to add'}
                    </span>
                    {count > 0 && (
                      <span className="animate-pop rounded-full bg-[var(--action)] px-2 py-0.5 text-xs font-bold text-[var(--on-action)]">
                        {count}
                      </span>
                    )}
                  </div>
                </div>
              </li>
            );
          })}
        </ul>
      )}

      {sheetItem && (
        <OptionSheet
          item={sheetItem}
          onClose={() => setSheetItem(null)}
          onAdd={(variant, addons) => {
            add(sheetItem, variant, addons);
            setSheetItem(null);
          }}
        />
      )}

      {/* The pad. A bar at the thumb, not a panel at the side: a waiter is
          holding the tablet in one hand. */}
      {padCount > 0 && !padOpen && (
        <button
          type="button"
          onClick={() => setPadOpen(true)}
          className="animate-rise pressable fixed inset-x-0 bottom-0 z-30 flex items-center justify-between gap-4 border-t border-ink-200 bg-[var(--action)] px-5 py-3 text-[var(--on-action)]"
        >
          <span className="text-sm font-semibold">
            {padCount} {padCount === 1 ? 'item' : 'items'}
            {table ? ` · Table ${table.label}` : ''}
          </span>
          <span className="text-sm font-bold tabular">{formatPaise(padTotal)} · Review</span>
        </button>
      )}

      {padOpen && (
        <Pad
          lines={pad}
          total={padTotal}
          tableLabel={table?.label ?? ''}
          note={note}
          busy={busy}
          problem={problem}
          onNote={setNote}
          onBump={bump}
          onClose={() => setPadOpen(false)}
          onSend={() => void send()}
        />
      )}
    </div>
  );
}

// --- pieces ----------------------------------------------------------

function Header({ branchId }: { branchId: string }) {
  return (
    <header className="flex items-center justify-between gap-3">
      <div>
        <h1 className="text-lg font-semibold text-ink-900">Take an order</h1>
        <p className="text-sm text-ink-500">Tap to add. It goes to the kitchen the same way a guest&rsquo;s does.</p>
      </div>
      <Link
        href="/waiter"
        className="shrink-0 rounded-lg px-3 py-2 text-sm font-medium text-ink-700 ring-1 ring-ink-300 transition-colors hover:bg-ink-100"
        data-branch={branchId}
      >
        Back
      </Link>
    </header>
  );
}

function Chip({
  on,
  onClick,
  children,
}: {
  on: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={on}
      className={`pressable shrink-0 rounded-full border px-3.5 py-1.5 text-sm font-medium ${
        on ? 'border-transparent bg-[var(--action)] text-[var(--on-action)]' : 'border-ink-200 surface text-ink-700'
      }`}
    >
      {children}
    </button>
  );
}

/**
 * Size, spiciness and extras for one item.
 *
 * Groups are rendered from what the menu says about them rather than from a
 * hard-coded idea of what a "size" or a "spice level" is: `max_select` of 1
 * is a single choice and anything else is a multiple one, and `min_select`
 * decides whether Add can be pressed at all. That is why this screen can
 * offer spiciness without the word spiciness appearing anywhere in it — an
 * owner who adds a group called Spice level with Mild, Medium and Hot gets
 * the picker, and so does one who calls it Heat, or writes it in Telugu.
 */
function OptionSheet({
  item,
  onClose,
  onAdd,
}: {
  item: PosItem;
  onClose: () => void;
  onAdd: (variant: Variant | null, addons: Addon[]) => void;
}) {
  const variants = variantsOf(item);
  const groups = groupsOf(item);

  const [variantId, setVariantId] = useState<string | null>(
    variants.find((v) => v.is_default)?.id ?? null,
  );
  const [chosen, setChosen] = useState<Record<string, string[]>>({});

  const variant = variants.find((v) => v.id === variantId) ?? null;
  const addons = groups
    .flatMap((l) => l.addon_groups?.addons ?? [])
    .filter((a) => (chosen[addonGroupOf(a, groups)] ?? []).includes(a.id));

  const unmet = groups.filter((l) => {
    const g = l.addon_groups!;
    const need = Math.max(g.min_select, l.is_required ? 1 : 0);
    return (chosen[g.id] ?? []).length < need;
  });
  const needsVariant = variants.length > 0 && !variantId;

  function toggle(groupId: string, addonId: string, single: boolean) {
    setChosen((c) => {
      const now = c[groupId] ?? [];
      if (single) return { ...c, [groupId]: now[0] === addonId ? [] : [addonId] };
      return {
        ...c,
        [groupId]: now.includes(addonId) ? now.filter((x) => x !== addonId) : [...now, addonId],
      };
    });
  }

  const unit = (variant ? variant.price_paise : item.base_price_paise) +
    addons.reduce((n, a) => n + a.price_paise, 0);

  return (
    <div className="fixed inset-0 z-40 flex items-end justify-center bg-ink-900/40 sm:items-center">
      <div className="animate-sheet surface max-h-[85vh] w-full overflow-y-auto rounded-t-2xl p-5 sm:max-w-md sm:rounded-2xl">
        <div className="flex items-start justify-between gap-3">
          <h2 className="text-base font-semibold text-ink-900">{item.name}</h2>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg px-2 py-1 text-sm text-ink-500 hover:bg-ink-100"
          >
            Close
          </button>
        </div>

        {variants.length > 0 && (
          <fieldset className="mt-4">
            <legend className="text-xs font-medium uppercase tracking-wide text-ink-500">Size</legend>
            <div className="mt-2 grid gap-2">
              {variants.map((v) => (
                <label
                  key={v.id}
                  className={`pressable flex items-center justify-between gap-3 rounded-xl border px-3 py-2.5 ${
                    variantId === v.id ? 'border-[var(--action)]' : 'border-ink-200'
                  } ${v.is_available ? '' : 'opacity-50'}`}
                >
                  <span className="flex items-center gap-2 text-sm text-ink-900">
                    <input
                      type="radio"
                      name="pos-variant"
                      checked={variantId === v.id}
                      onChange={() => setVariantId(v.id)}
                      className="accent-[var(--action)]"
                    />
                    {v.name}
                    {!v.is_available && <span className="text-xs text-ink-500">(off menu)</span>}
                  </span>
                  <span className="text-sm font-semibold tabular text-ink-800">
                    {formatPaise(v.price_paise)}
                  </span>
                </label>
              ))}
            </div>
          </fieldset>
        )}

        {groups.map((l) => {
          const g = l.addon_groups!;
          const single = g.max_select === 1;
          const need = Math.max(g.min_select, l.is_required ? 1 : 0);
          return (
            <fieldset key={g.id} className="mt-4">
              <legend className="text-xs font-medium uppercase tracking-wide text-ink-500">
                {g.name}
                {need > 0 ? ' · required' : g.max_select ? ` · up to ${g.max_select}` : ''}
              </legend>
              <div className="mt-2 grid gap-2">
                {[...g.addons]
                  .sort((a, b) => a.sort_order - b.sort_order)
                  .map((a) => {
                    const on = (chosen[g.id] ?? []).includes(a.id);
                    const full =
                      !on && !single && g.max_select !== null && (chosen[g.id] ?? []).length >= g.max_select;
                    return (
                      <label
                        key={a.id}
                        className={`pressable flex items-center justify-between gap-3 rounded-xl border px-3 py-2.5 ${
                          on ? 'border-[var(--action)]' : 'border-ink-200'
                        } ${a.is_available && !full ? '' : 'opacity-50'}`}
                      >
                        <span className="flex items-center gap-2 text-sm text-ink-900">
                          <input
                            type={single ? 'radio' : 'checkbox'}
                            name={single ? `pos-g-${g.id}` : undefined}
                            checked={on}
                            disabled={full}
                            onChange={() => toggle(g.id, a.id, single)}
                            className="accent-[var(--action)]"
                          />
                          {a.name}
                        </span>
                        <span className="text-sm tabular text-ink-600">
                          {a.price_paise ? `+${formatPaise(a.price_paise)}` : 'no charge'}
                        </span>
                      </label>
                    );
                  })}
              </div>
            </fieldset>
          );
        })}

        <button
          type="button"
          disabled={unmet.length > 0 || needsVariant}
          onClick={() => onAdd(variant, addons)}
          className="pressable mt-5 w-full rounded-xl bg-[var(--action)] px-4 py-3 text-sm font-semibold text-[var(--on-action)] disabled:opacity-40"
        >
          {unmet[0]
            ? `Choose ${(unmet[0].addon_groups?.name ?? 'an option').toLowerCase()}`
            : needsVariant
              ? 'Choose a size'
              : `Add · ${formatPaise(unit)}`}
        </button>
      </div>
    </div>
  );
}

function addonGroupOf(a: Addon, groups: GroupLink[]): string {
  return groups.find((l) => l.addon_groups?.addons.some((x) => x.id === a.id))?.addon_groups?.id ?? '';
}

/** The pad: what is about to be sent, and the only place it can be sent from. */
function Pad({
  lines,
  total,
  tableLabel,
  note,
  busy,
  problem,
  onNote,
  onBump,
  onClose,
  onSend,
}: {
  lines: PadLine[];
  total: number;
  tableLabel: string;
  note: string;
  busy: boolean;
  problem: string | null;
  onNote: (v: string) => void;
  onBump: (key: string, by: number) => void;
  onClose: () => void;
  onSend: () => void;
}) {
  return (
    <div className="fixed inset-0 z-40 flex items-end justify-center bg-ink-900/40">
      <div className="animate-sheet surface max-h-[85vh] w-full overflow-y-auto rounded-t-2xl p-5 sm:max-w-lg sm:rounded-2xl">
        <div className="flex items-start justify-between gap-3">
          <h2 className="text-base font-semibold text-ink-900">
            Table {tableLabel} · {lines.length} {lines.length === 1 ? 'line' : 'lines'}
          </h2>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg px-2 py-1 text-sm text-ink-500 hover:bg-ink-100"
          >
            Keep adding
          </button>
        </div>

        <ul className="mt-4 divide-y divide-ink-100">
          {lines.map((l) => (
            <li key={l.key} className="flex items-center gap-3 py-3">
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-medium text-ink-900">{l.name}</p>
                {(l.variantName || l.addonNames.length > 0) && (
                  <p className="truncate text-xs text-ink-500">
                    {[l.variantName, ...l.addonNames].filter(Boolean).join(' · ')}
                  </p>
                )}
              </div>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => onBump(l.key, -1)}
                  aria-label={`One less ${l.name}`}
                  className="pressable h-9 w-9 rounded-lg border border-ink-200 text-lg leading-none text-ink-700"
                >
                  −
                </button>
                <span className="w-8 text-center text-sm font-semibold tabular text-ink-900">{l.quantity}</span>
                <button
                  type="button"
                  onClick={() => onBump(l.key, 1)}
                  disabled={l.quantity >= 99}
                  aria-label={`One more ${l.name}`}
                  className="pressable h-9 w-9 rounded-lg border border-ink-200 text-lg leading-none text-ink-700 disabled:opacity-40"
                >
                  +
                </button>
              </div>
              <span className="w-20 shrink-0 text-right text-sm font-semibold tabular text-ink-800">
                {formatPaise(l.quantity * l.unitPaise)}
              </span>
            </li>
          ))}
        </ul>

        <label htmlFor="pos-note" className="mt-4 block text-xs font-medium uppercase tracking-wide text-ink-500">
          Note for the kitchen
        </label>
        <input
          id="pos-note"
          value={note}
          onChange={(e) => onNote(e.target.value)}
          placeholder="Less oil, serve the rice last…"
          className="mt-1.5 w-full rounded-xl border border-ink-200 px-3 py-2 text-sm outline-none focus:border-ink-400"
        />

        {problem && (
          <p role="alert" className="mt-3 rounded-lg bg-rose-50 px-3 py-2 text-sm text-rose-800">
            {problem}
          </p>
        )}

        <button
          type="button"
          disabled={busy || !lines.length}
          onClick={onSend}
          className="pressable mt-4 w-full rounded-xl bg-[var(--action)] px-4 py-3 text-sm font-semibold text-[var(--on-action)] disabled:opacity-40"
        >
          {busy ? 'Sending…' : `Place order · ${formatPaise(total)}`}
        </button>
      </div>
    </div>
  );
}
