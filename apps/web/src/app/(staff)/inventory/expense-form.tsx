'use client';

import { useState } from 'react';
import { parseRupeesToPaise } from '@tabletap/shared';
import { Card } from '@/components/ui';

export type CategoryOption = { key: string; label: string; nature: string };

/**
 * Recording an expense (requirement 51).
 *
 * Goes through `record_expense` rather than inserting directly, because the
 * category is resolved by key: the catalogue is shared across restaurants and
 * a restaurant may add its own under the same key, and a screen passing a
 * UUID from a dropdown cannot tell which one it picked.
 *
 * Tax is entered separately and not computed. A supplier bill states its GST,
 * and re-deriving it from the total would disagree with the paper by a rupee
 * often enough to matter at filing time.
 */
export function ExpenseForm({
  categories,
  suppliers,
  busy,
  onRecord,
}: {
  categories: CategoryOption[];
  suppliers: { id: string; name: string }[];
  busy: boolean;
  onRecord: (args: Record<string, unknown>) => void;
}) {
  const [open, setOpen] = useState(false);
  const [category, setCategory] = useState(categories[0]?.key ?? '');
  const [amount, setAmount] = useState('');
  const [tax, setTax] = useState('');
  const [description, setDescription] = useState('');
  const [reference, setReference] = useState('');
  const [method, setMethod] = useState('');
  const [supplier, setSupplier] = useState('');
  const [date, setDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [recurring, setRecurring] = useState(false);
  const [recurrence, setRecurrence] = useState('monthly');
  const [problem, setProblem] = useState<string | null>(null);

  if (!open) {
    return (
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="rounded-md bg-neutral-900 px-3 py-1.5 text-sm text-white"
      >
        Record an expense
      </button>
    );
  }

  return (
    <Card title="New expense">
      <form
        className="space-y-2"
        onSubmit={(e) => {
          e.preventDefault();
          const paise = parseRupeesToPaise(amount);
          if (paise === null || paise <= 0) {
            setProblem('Enter an amount like 4000 or 3999.50');
            return;
          }
          const taxPaise = tax.trim() ? parseRupeesToPaise(tax) : 0;
          if (taxPaise === null) {
            setProblem('The tax should look like 720 or 719.82');
            return;
          }
          if (taxPaise > paise) {
            setProblem('The tax cannot be more than the expense itself.');
            return;
          }
          if (!description.trim()) {
            setProblem('Say what it was for — an amount with no description is useless at year end.');
            return;
          }
          setProblem(null);
          onRecord({
            p_category_key: category,
            p_amount_paise: paise,
            p_description: description.trim(),
            p_expense_date: date,
            p_tax_paise: taxPaise,
            p_payment_method: method || null,
            p_reference: reference.trim() || null,
            p_supplier_id: supplier || null,
            p_is_recurring: recurring,
            p_recurrence: recurring ? recurrence : null,
          });
          setAmount('');
          setTax('');
          setDescription('');
          setReference('');
          setOpen(false);
        }}
      >
        <div className="grid gap-2 sm:grid-cols-2">
          <label className="block">
            <span className="mb-1 block text-xs text-neutral-500">What kind</span>
            <select
              value={category}
              onChange={(e) => setCategory(e.target.value)}
              className="w-full rounded-md border border-neutral-300 px-2 py-1.5 text-sm"
            >
              {categories.map((c) => (
                <option key={c.key} value={c.key}>
                  {c.label}
                </option>
              ))}
            </select>
          </label>
          <label className="block">
            <span className="mb-1 block text-xs text-neutral-500">When</span>
            <input
              type="date"
              value={date}
              onChange={(e) => setDate(e.target.value)}
              className="w-full rounded-md border border-neutral-300 px-2 py-1.5 text-sm"
            />
          </label>
          <label className="block">
            <span className="mb-1 block text-xs text-neutral-500">Amount ₹</span>
            <input
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              inputMode="decimal"
              placeholder="4000"
              className="w-full rounded-md border border-neutral-300 px-2 py-1.5 text-sm"
            />
          </label>
          <label className="block">
            <span className="mb-1 block text-xs text-neutral-500">Of which GST ₹</span>
            <input
              value={tax}
              onChange={(e) => setTax(e.target.value)}
              inputMode="decimal"
              placeholder="720"
              className="w-full rounded-md border border-neutral-300 px-2 py-1.5 text-sm"
            />
            <span className="mt-0.5 block text-xs text-neutral-400">
              Copy it from the bill rather than working it out
            </span>
          </label>
          <label className="block">
            <span className="mb-1 block text-xs text-neutral-500">Paid by</span>
            <select
              value={method}
              onChange={(e) => setMethod(e.target.value)}
              className="w-full rounded-md border border-neutral-300 px-2 py-1.5 text-sm"
            >
              <option value="">Not recorded</option>
              {['cash', 'upi', 'bank_transfer', 'card', 'credit'].map((m) => (
                <option key={m} value={m}>
                  {m.replace('_', ' ')}
                </option>
              ))}
            </select>
          </label>
          <label className="block">
            <span className="mb-1 block text-xs text-neutral-500">Supplier (optional)</span>
            <select
              value={supplier}
              onChange={(e) => setSupplier(e.target.value)}
              className="w-full rounded-md border border-neutral-300 px-2 py-1.5 text-sm"
            >
              <option value="">None</option>
              {suppliers.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          </label>
        </div>

        <label className="block">
          <span className="mb-1 block text-xs text-neutral-500">What it was for</span>
          <input
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="Gas cylinder refill, two units"
            className="w-full rounded-md border border-neutral-300 px-2 py-1.5 text-sm"
          />
        </label>

        <label className="block">
          <span className="mb-1 block text-xs text-neutral-500">Bill or reference number</span>
          <input
            value={reference}
            onChange={(e) => setReference(e.target.value)}
            className="w-full rounded-md border border-neutral-300 px-2 py-1.5 text-sm"
          />
        </label>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setRecurring((v) => !v)}
            className={`rounded-md px-3 py-1.5 text-xs ${
              recurring ? 'bg-neutral-900 text-white' : 'border border-neutral-300 text-neutral-600'
            }`}
          >
            {recurring ? 'Recurring' : 'One-off'}
          </button>
          {recurring ? (
            <>
              <select
                value={recurrence}
                onChange={(e) => setRecurrence(e.target.value)}
                className="rounded-md border border-neutral-300 px-2 py-1.5 text-sm"
              >
                {['monthly', 'quarterly', 'annual'].map((r) => (
                  <option key={r} value={r}>
                    {r}
                  </option>
                ))}
              </select>
              <span className="text-xs text-neutral-500">
                Marks it as recurring for reporting — nothing creates next month&apos;s entry for you.
              </span>
            </>
          ) : null}
        </div>

        {problem ? <p className="text-xs text-red-600">{problem}</p> : null}

        <div className="flex gap-2">
          <button
            type="submit"
            disabled={busy}
            className="rounded-md bg-neutral-900 px-3 py-1.5 text-sm text-white disabled:opacity-40"
          >
            Record it
          </button>
          <button
            type="button"
            onClick={() => setOpen(false)}
            className="rounded-md border border-neutral-300 px-3 py-1.5 text-sm"
          >
            Cancel
          </button>
        </div>
      </form>
    </Card>
  );
}
