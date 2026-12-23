'use client';

import { useCallback, useMemo, useState } from 'react';
import { parseRupeesToPaise } from '@tabletap/shared';
import { createClient } from '@/lib/supabase/client';
import { Goods } from './goods';
import { Card, EmptyState, Money, Pill, Stat } from '@/components/ui';
import { ExpenseForm } from './expense-form';
import {
  MOVEMENT_LABELS,
  type CategoryOption,
  type ExpenseEntryRow,
  type ExpenseSummaryRow,
  type MovementRow,
  type StockRow,
} from './types';

type Props = {
  stock: StockRow[];
  movements: MovementRow[];
  expenses: ExpenseSummaryRow[];
  entries: ExpenseEntryRow[];
  categories: CategoryOption[];
  suppliers: { id: string; name: string }[];
  units: string[];
  mayStock: boolean;
  mayExpense: boolean;
  restaurantId: string;
  branchId: string | null;
  branches: { id: string; name: string }[];
};

export function Inventory({
  stock: initialStock,
  movements: initialMovements,
  expenses: initialExpenses,
  entries: initialEntries,
  categories,
  suppliers,
  units,
  mayStock,
  mayExpense,
  restaurantId,
  branchId,
  branches,
}: Props) {
  const supabase = useMemo(() => createClient(), []);
  const [stock, setStock] = useState(initialStock);
  const [movements, setMovements] = useState(initialMovements);
  const [expenses, setExpenses] = useState(initialExpenses);
  const [entries, setEntries] = useState(initialEntries);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Saving a delivery changes a shelf and a ledger and shows almost nothing
  // on screen, so without a word of confirmation you cannot tell it worked.
  const [note, setNote] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    const [s, m, sum, ent] = await Promise.all([
      supabase.from('v_stock_levels').select('*').order('is_low', { ascending: false }).order('name'),
      supabase
        .from('stock_movements')
        .select('id, ingredient_id, kind, quantity_delta, balance_after, reason, occurred_at')
        .order('occurred_at', { ascending: false })
        .limit(40),
      supabase.from('v_expense_summary').select('*').order('month', { ascending: false }).limit(60),
      supabase.from('v_expense_entries').select('*').order('expense_date', { ascending: false }).limit(40),
    ]);
    if (s.data) setStock(s.data as StockRow[]);
    if (m.data) setMovements(m.data as MovementRow[]);
    if (sum.data) setExpenses(sum.data as ExpenseSummaryRow[]);
    if (ent.data) setEntries(ent.data as ExpenseEntryRow[]);
  }, [supabase]);

  // The RPC counterpart of `write`: same busy flag, same error surface, same
  // refresh afterwards, so a delivery lands on the screen like anything else.
  const callRpc = useCallback(
    async (fn: string, args: Record<string, unknown>, success: string) => {
      setBusy(true);
      setError(null);
      setNote(null);
      const { error: failure } = await supabase.rpc(fn, args);
      if (failure) {
        setError(failure.message);
      } else {
        await refresh();
        setNote(success);
      }
      setBusy(false);
    },
    [supabase, refresh],
  );

  const write = useCallback(
    async (work: () => PromiseLike<{ error: { message: string } | null }>) => {
      setBusy(true);
      setError(null);
      const { error: failure } = await work();
      if (failure) setError(failure.message);
      else await refresh();
      setBusy(false);
    },
    [refresh],
  );

  /**
   * Stock is never written directly — `stock_movements` has an apply trigger
   * that maintains `ingredients.stock_quantity`, and that is the only thing
   * allowed to move it. Writing the level would put the ledger and the level
   * out of step, and the ledger is the part an auditor reads.
   */
  const recordMovement = useCallback(
    (ingredientId: string, kind: MovementRow['kind'], delta: number, reason: string | null) =>
      write(() =>
        supabase.from('stock_movements').insert({
          restaurant_id: restaurantId,
          branch_id: branchId,
          ingredient_id: ingredientId,
          kind,
          quantity_delta: delta,
          reason,
        }),
      ),
    [write, supabase, restaurantId, branchId],
  );

  const recordExpense = useCallback(
    (args: Record<string, unknown>) =>
      write(async () => {
        const { error: failure } = await supabase.rpc('record_expense', args);
        return { error: failure };
      }),
    [write, supabase],
  );

  const low = stock.filter((s) => s.is_low);
  const value = stock.reduce((sum, s) => sum + Number(s.stock_value_paise), 0);
  const thisMonth = expenses.filter((e) => e.month === expenses[0]?.month);
  const spent = thisMonth.reduce((sum, e) => sum + Number(e.total_paise), 0);

  return (
    <div className="space-y-4">
      <h1 className="text-xl font-semibold">Stock and spending</h1>

      {error ? (
        <p role="alert" className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">
          {error}
        </p>
      ) : null}

      {note ? (
        <p role="status" className="rounded-md bg-emerald-50 px-3 py-2 text-sm text-emerald-800">
          {note}
        </p>
      ) : null}

      <div className="grid gap-3 sm:grid-cols-3">
        {mayStock ? (
          <>
            <Stat label="Short of" value={String(low.length)} hint="at or below the minimum" />
            <Stat label="On the shelf" value={<Money paise={value} />} hint="at average cost" />
          </>
        ) : null}
        {mayExpense ? (
          <Stat
            label="Spent this month"
            value={<Money paise={spent} />}
            hint={thisMonth.length > 0 ? `${thisMonth.length} categories` : 'nothing recorded'}
          />
        ) : null}
      </div>

      {mayStock ? (
        <>
          {low.length > 0 ? (
            <Card title="Running out">
              <ul className="space-y-2">
                {low.map((row) => (
                  <li key={row.ingredient_id} className="flex flex-wrap items-center gap-2 text-sm">
                    <span className="flex-1 font-medium">{row.name}</span>
                    <Pill tone="warn">
                      {trim(row.stock_quantity)} {row.unit_code} left · short{' '}
                      {trim(row.short_by)}
                    </Pill>
                    {row.supplier_name ? (
                      <span className="text-xs text-ink-500">{row.supplier_name}</span>
                    ) : null}
                  </li>
                ))}
              </ul>
            </Card>
          ) : null}

          <Card title="Everything in stock">
            {stock.length === 0 ? (
              <EmptyState
                title="No ingredients yet"
                body="Add what the kitchen buys, and recipes will draw it down as food is served."
              />
            ) : (
              <ul className="divide-y divide-ink-100">
                {stock.map((row) => (
                  <StockLine
                    key={row.ingredient_id}
                    row={row}
                    busy={busy}
                    onMove={(kind, delta, reason) => recordMovement(row.ingredient_id, kind, delta, reason)}
                  />
                ))}
              </ul>
            )}

            <NewIngredient
              units={units}
              busy={busy}
              onAdd={(draft) =>
                write(() =>
                  supabase.from('ingredients').insert({
                    restaurant_id: restaurantId,
                    branch_id: branchId,
                    ...draft,
                  }),
                )
              }
            />
          </Card>

          <Goods
            ingredients={stock.map((r) => ({
              ingredient_id: r.ingredient_id, name: r.name, unit_code: r.unit_code,
            }))}
            units={units}
            suppliers={suppliers}
            branchId={branchId}
            branches={branches}
            onDone={callRpc}
          />

          <Card title="Recent movements">
            {movements.length === 0 ? (
              <p className="text-sm text-ink-500">Nothing has moved yet.</p>
            ) : (
              <ul className="space-y-1 text-sm">
                {movements.map((m) => {
                  const ingredient = stock.find((s) => s.ingredient_id === m.ingredient_id);
                  return (
                    <li key={m.id} className="flex flex-wrap items-baseline gap-2">
                      <span className="text-xs text-ink-400">{when(m.occurred_at)}</span>
                      <span className="flex-1">{ingredient?.name ?? 'Removed ingredient'}</span>
                      <span className="text-ink-500">{MOVEMENT_LABELS[m.kind]}</span>
                      <span className={Number(m.quantity_delta) < 0 ? 'text-red-600' : 'text-green-700'}>
                        {Number(m.quantity_delta) > 0 ? '+' : ''}
                        {trim(m.quantity_delta)}
                      </span>
                    </li>
                  );
                })}
              </ul>
            )}
          </Card>
        </>
      ) : null}

      {mayExpense ? (
        <>
          <ExpenseForm
            categories={categories}
            suppliers={suppliers}
            busy={busy}
            onRecord={recordExpense}
          />

          <Card title="Recent entries">
            {entries.length === 0 ? (
              <p className="text-sm text-ink-500">Nothing recorded yet.</p>
            ) : (
              <ul className="divide-y divide-ink-100 text-sm">
                {entries.map((e) => (
                  <li key={e.expense_id} className="flex flex-wrap items-baseline gap-2 py-1.5">
                    <span className="w-16 text-xs text-ink-400">{day(e.expense_date)}</span>
                    <span className="min-w-0 flex-1">
                      {e.description}
                      {e.supplier_name ? (
                        <span className="ml-2 text-xs text-ink-400">{e.supplier_name}</span>
                      ) : null}
                    </span>
                    <span className="text-xs text-ink-500">{e.category}</span>
                    {e.is_recurring ? <Pill tone="info">{e.recurrence}</Pill> : null}
                    {Number(e.tax_paise) > 0 ? (
                      <span className="text-xs text-ink-400">
                        incl GST <Money paise={Number(e.tax_paise)} />
                      </span>
                    ) : null}
                    <Money paise={Number(e.amount_paise)} />
                  </li>
                ))}
              </ul>
            )}
          </Card>

          <Card title="Spending by category">
          {expenses.length === 0 ? (
            <EmptyState title="Nothing recorded" body="Rent, salaries, gas, repairs — they go here." />
          ) : (
            <ul className="divide-y divide-ink-100 text-sm">
              {expenses.map((e) => (
                <li key={`${e.month}-${e.category}`} className="flex flex-wrap items-baseline gap-2 py-1.5">
                  <span className="w-20 text-xs text-ink-400">{month(e.month)}</span>
                  <span className="flex-1">{e.category}</span>
                  <Pill tone={e.category_nature === 'fixed' ? 'neutral' : 'info'}>
                    {e.category_nature}
                  </Pill>
                  <span className="text-xs text-ink-400">
                    {e.entries} {e.entries === 1 ? 'entry' : 'entries'}
                  </span>
                  <Money paise={Number(e.total_paise)} />
                </li>
              ))}
              </ul>
            )}
          </Card>
        </>
      ) : null}
    </div>
  );
}

/**
 * The three things that actually happen to stock between deliveries: a count
 * that disagrees with the books, something thrown away, and a delivery. Each
 * is a movement with its own kind, because "why is there less flour" is a
 * question the ledger should answer without anyone guessing.
 */
function StockLine({
  row,
  busy,
  onMove,
}: {
  row: StockRow;
  busy: boolean;
  onMove: (kind: MovementRow['kind'], delta: number, reason: string | null) => void;
}) {
  const [open, setOpen] = useState(false);
  const [counted, setCounted] = useState('');
  const [wasted, setWasted] = useState('');
  const [delivered, setDelivered] = useState('');
  const [reason, setReason] = useState('');
  const [problem, setProblem] = useState<string | null>(null);

  return (
    <li className="py-2">
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" onClick={() => setOpen((v) => !v)} className="min-w-0 flex-1 text-left">
          <span className="font-medium">{row.name}</span>
          <span className="ml-2 text-sm text-ink-500">
            {trim(row.stock_quantity)} {row.unit_code}
          </span>
          {row.category ? <span className="ml-2 text-xs text-ink-400">{row.category}</span> : null}
        </button>
        {row.is_low ? <Pill tone="warn">Low</Pill> : null}
        <span className="text-xs text-ink-400">
          <Money paise={Number(row.stock_value_paise)} />
        </span>
      </div>

      {open ? (
        <div className="mt-2 space-y-2 rounded-md bg-ink-50 p-2">
          <div className="grid gap-2 sm:grid-cols-3">
            <Qty label={`Counted (${row.unit_code})`} value={counted} onChange={setCounted} />
            <Qty label="Wasted" value={wasted} onChange={setWasted} />
            <Qty label="Delivered" value={delivered} onChange={setDelivered} />
          </div>
          <input
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder="Why — spoiled, spilled, recount"
            className="w-full rounded-md border border-ink-300 px-2 py-1.5 text-sm"
          />
          {problem ? <p className="text-xs text-red-600">{problem}</p> : null}
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              disabled={busy || !counted.trim()}
              onClick={() => {
                const n = Number(counted);
                if (!Number.isFinite(n) || n < 0) {
                  setProblem('A count is a number, like 4 or 12.5');
                  return;
                }
                const delta = n - Number(row.stock_quantity);
                if (delta === 0) {
                  setProblem('That is what the books already say.');
                  return;
                }
                setProblem(null);
                // An adjustment records the difference, not the new level:
                // the ledger has to show what changed, by how much, and why.
                onMove('adjustment', delta, reason.trim() || 'stock count');
                setCounted('');
                setReason('');
              }}
              className="rounded-md border border-ink-300 px-3 py-1.5 text-sm disabled:opacity-40"
            >
              Record count
            </button>
            <button
              type="button"
              disabled={busy || !wasted.trim()}
              onClick={() => {
                const n = Number(wasted);
                if (!Number.isFinite(n) || n <= 0) {
                  setProblem('How much was wasted?');
                  return;
                }
                setProblem(null);
                onMove('wastage', -n, reason.trim() || null);
                setWasted('');
                setReason('');
              }}
              className="rounded-md border border-ink-300 px-3 py-1.5 text-sm disabled:opacity-40"
            >
              Record waste
            </button>
            <button
              type="button"
              disabled={busy || !delivered.trim()}
              onClick={() => {
                const n = Number(delivered);
                if (!Number.isFinite(n) || n <= 0) {
                  setProblem('How much arrived?');
                  return;
                }
                setProblem(null);
                onMove('purchase', n, reason.trim() || null);
                setDelivered('');
                setReason('');
              }}
              className="pressable rounded-md bg-[var(--action)] px-3 py-1.5 text-sm text-[var(--on-action)] disabled:opacity-40"
            >
              Record delivery
            </button>
          </div>
          <p className="text-xs text-ink-500">
            Stock is never set directly — each of these writes a movement, and the movement is what
            moves the level. That way the ledger and the shelf always agree.
          </p>
        </div>
      ) : null}
    </li>
  );
}

function NewIngredient({
  units,
  busy,
  onAdd,
}: {
  units: string[];
  busy: boolean;
  onAdd: (draft: Record<string, unknown>) => void;
}) {
  const [name, setName] = useState('');
  const [unit, setUnit] = useState(units[0] ?? 'kg');
  const [min, setMin] = useState('');
  const [cost, setCost] = useState('');

  return (
    <form
      className="mt-3 flex flex-wrap items-end gap-2 border-t border-ink-200 pt-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (!name.trim()) return;
        const costPaise = cost.trim() ? parseRupeesToPaise(cost) : 0;
        onAdd({
          name: name.trim(),
          unit_code: unit,
          min_stock_quantity: min.trim() ? Number(min) : 0,
          avg_cost_paise: costPaise ?? 0,
        });
        setName('');
        setMin('');
        setCost('');
      }}
    >
      <label className="min-w-0 flex-1">
        <span className="mb-1 block text-xs text-ink-500">New ingredient</span>
        <input
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="Paneer"
          className="w-full rounded-md border border-ink-300 px-2 py-1.5 text-sm"
        />
      </label>
      <label className="w-24">
        <span className="mb-1 block text-xs text-ink-500">Unit</span>
        <select
          value={unit}
          onChange={(e) => setUnit(e.target.value)}
          className="w-full rounded-md border border-ink-300 px-2 py-1.5 text-sm"
        >
          {units.map((u) => (
            <option key={u} value={u}>
              {u}
            </option>
          ))}
        </select>
      </label>
      <label className="w-28">
        <span className="mb-1 block text-xs text-ink-500">Tell me below</span>
        <input
          value={min}
          onChange={(e) => setMin(e.target.value)}
          inputMode="decimal"
          placeholder="2"
          className="w-full rounded-md border border-ink-300 px-2 py-1.5 text-sm"
        />
      </label>
      <label className="w-28">
        <span className="mb-1 block text-xs text-ink-500">Cost per unit ₹</span>
        <input
          value={cost}
          onChange={(e) => setCost(e.target.value)}
          inputMode="decimal"
          placeholder="320"
          className="w-full rounded-md border border-ink-300 px-2 py-1.5 text-sm"
        />
      </label>
      <button
        type="submit"
        disabled={busy || !name.trim()}
        className="rounded-md border border-ink-300 px-3 py-1.5 text-sm disabled:opacity-40"
      >
        Add
      </button>
    </form>
  );
}

function Qty({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
}) {
  return (
    <label className="block">
      <span className="mb-1 block text-xs text-ink-500">{label}</span>
      <input
        value={value}
        onChange={(e) => onChange(e.target.value)}
        inputMode="decimal"
        className="w-full rounded-md border border-ink-300 px-2 py-1.5 text-sm"
      />
    </label>
  );
}

/** Quantities are numeric(14,3) — drop trailing zeros so 2.000 reads as 2. */
function trim(n: number | string): string {
  const value = Number(n);
  return Number.isInteger(value) ? String(value) : String(Number(value.toFixed(3)));
}

function when(iso: string): string {
  return new Date(iso).toLocaleString('en-IN', {
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function day(iso: string): string {
  return new Date(iso).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
}

function month(iso: string): string {
  return new Date(iso).toLocaleDateString('en-IN', { month: 'short', year: '2-digit' });
}
