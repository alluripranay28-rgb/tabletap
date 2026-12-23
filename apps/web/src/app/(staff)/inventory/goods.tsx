'use client';

import { useState } from 'react';
import { Card, Money, Pill } from '@/components/ui';

type Ing = { ingredient_id: string; name: string; unit_code: string };
type Line = { ingredient_id: string; quantity: string; unit_code: string; rupees: string };

const WASTE_KINDS = ['spoilage', 'breakage', 'overcooked', 'expired', 'spillage', 'other'] as const;

function blankLine(ing: Ing | undefined): Line {
  return { ingredient_id: ing?.ingredient_id ?? '', quantity: '', unit_code: ing?.unit_code ?? 'kg', rupees: '' };
}

/**
 * Stock coming in, and stock thrown away.
 *
 * Both sit on the stock screen rather than on pages of their own because
 * they are the two things that happen to a shelf, and whoever does one is
 * standing in the store room doing the other.
 *
 * Prices are typed in rupees and sent in paise. Nobody writes 6000 for sixty
 * rupees, and the one place that conversion should live is the edge where a
 * person types a number.
 */
export function Goods({
  ingredients,
  units,
  suppliers,
  branchId,
  branches,
  onDone,
}: {
  ingredients: Ing[];
  units: string[];
  suppliers: { id: string; name: string }[];
  branchId: string | null;
  branches: { id: string; name: string }[];
  onDone: (fn: string, args: Record<string, unknown>, success: string) => Promise<void>;
}) {
  const [branch, setBranch] = useState(branchId ?? (branches.length === 1 ? branches[0]!.id : ''));
  const mustPickBranch = !branchId && branches.length > 1;

  const [lines, setLines] = useState<Line[]>([blankLine(ingredients[0])]);
  const [supplier, setSupplier] = useState('');
  const [invoice, setInvoice] = useState('');
  const [taxRupees, setTaxRupees] = useState('');
  const [busy, setBusy] = useState(false);

  const [wIng, setWIng] = useState(ingredients[0]?.ingredient_id ?? '');
  const [wQty, setWQty] = useState('');
  const [wUnit, setWUnit] = useState(ingredients[0]?.unit_code ?? 'kg');
  const [wKind, setWKind] = useState<string>('spoilage');
  const [wReason, setWReason] = useState('');

  // These forms mount before there is anything to put in them: the stock list
  // arrives after the first ingredient is added, on the same component
  // instance. A <select> then DISPLAYS the first option while the state behind
  // it still holds the empty string it started with — so the submit button
  // stays disabled for a form that looks completely filled in, and says
  // nothing about why.
  //
  // Resolved rather than corrected in an effect. "Nothing chosen" genuinely
  // means "the one the select is showing", so that is what these read, and
  // display, readiness and submit all go through them and cannot disagree.
  const first = ingredients[0];
  const pickedId = (l: Line) => l.ingredient_id || first?.ingredient_id || '';
  const pickedUnit = (l: Line) => (l.ingredient_id ? l.unit_code : first?.unit_code ?? l.unit_code);
  const wIngId = wIng || first?.ingredient_id || '';
  const wUnitCode = wIng ? wUnit : first?.unit_code ?? wUnit;

  // Shown as it is typed, so a wrong figure is caught before it is saved and
  // not after it has moved the shelf.
  const subtotalPaise = lines.reduce((sum, l) => {
    const q = Number(l.quantity), r = Number(l.rupees);
    return sum + (Number.isFinite(q) && Number.isFinite(r) ? Math.round(q * r * 100) : 0);
  }, 0);
  const taxPaise = Math.round((Number(taxRupees) || 0) * 100);

  const ready = branch && lines.some((l) => pickedId(l) && Number(l.quantity) > 0 && l.rupees !== '');

  async function submitDelivery() {
    setBusy(true);
    try {
      await onDone(
        'record_purchase',
        {
          p_branch_id: branch,
          p_items: lines
            .filter((l) => pickedId(l) && Number(l.quantity) > 0)
            .map((l) => ({
              ingredient_id: pickedId(l),
              quantity: Number(l.quantity),
              unit_code: pickedUnit(l),
              unit_cost_paise: Math.round(Number(l.rupees) * 100),
            })),
          p_supplier_id: supplier || null,
          p_invoice_number: invoice || null,
          p_tax_paise: taxPaise,
        },
        'Delivery recorded.',
      );
      setLines([blankLine(ingredients[0])]);
      setInvoice('');
      setTaxRupees('');
    } finally {
      setBusy(false);
    }
  }

  async function submitWastage() {
    setBusy(true);
    try {
      await onDone(
        'record_wastage',
        { p_branch_id: branch, p_ingredient_id: wIngId, p_quantity: Number(wQty),
          p_unit_code: wUnitCode, p_kind: wKind, p_reason: wReason },
        'Wastage recorded.',
      );
      setWQty('');
      setWReason('');
    } finally {
      setBusy(false);
    }
  }

  if (ingredients.length === 0) {
    return (
      <Card title="Deliveries and wastage">
        <p className="text-sm text-ink-500">
          Add an ingredient first — a delivery has to land somewhere.
        </p>
      </Card>
    );
  }

  const field = 'rounded-lg border border-ink-300 surface px-2 py-1.5 text-sm text-ink-900 outline-none focus:border-ink-500';

  return (
    <>
      <Card title="Record a delivery">
        <div className="space-y-3">
          {mustPickBranch && (
            <select aria-label="Branch" value={branch} onChange={(e) => setBranch(e.target.value)}
              className={`w-full ${field}`}>
              <option value="">Which branch?</option>
              {branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
            </select>
          )}

          <ul className="space-y-2">
            {lines.map((line, i) => (
              <li key={i} className="grid grid-cols-2 gap-2 sm:grid-cols-5">
                <select
                  aria-label="Ingredient"
                  value={pickedId(line)}
                  onChange={(e) => {
                    const ing = ingredients.find((x) => x.ingredient_id === e.target.value);
                    setLines((ls) => ls.map((l, j) => j === i
                      ? { ...l, ingredient_id: e.target.value, unit_code: ing?.unit_code ?? l.unit_code }
                      : l));
                  }}
                  className={`col-span-2 ${field}`}
                >
                  {ingredients.map((ing) => (
                    <option key={ing.ingredient_id} value={ing.ingredient_id}>{ing.name}</option>
                  ))}
                </select>
                <input aria-label="Quantity" inputMode="decimal" placeholder="Qty" value={line.quantity}
                  onChange={(e) => setLines((ls) => ls.map((l, j) => j === i ? { ...l, quantity: e.target.value } : l))}
                  className={`tabular ${field}`} />
                <select aria-label="Unit" value={pickedUnit(line)}
                  onChange={(e) => setLines((ls) => ls.map((l, j) => j === i ? { ...l, unit_code: e.target.value } : l))}
                  className={field}>
                  {units.map((u) => <option key={u} value={u}>{u}</option>)}
                </select>
                <input aria-label="Price per unit in rupees" inputMode="decimal" placeholder="₹ / unit"
                  value={line.rupees}
                  onChange={(e) => setLines((ls) => ls.map((l, j) => j === i ? { ...l, rupees: e.target.value } : l))}
                  className={`tabular ${field}`} />
              </li>
            ))}
          </ul>

          <div className="flex flex-wrap items-center gap-2">
            <button type="button" onClick={() => setLines((ls) => [...ls, blankLine(ingredients[0])])}
              className="pressable rounded-lg border border-ink-300 px-3 py-1.5 text-sm font-medium text-ink-800">
              Another line
            </button>
            {lines.length > 1 && (
              <button type="button" onClick={() => setLines((ls) => ls.slice(0, -1))}
                className="pressable rounded-lg border border-ink-300 px-3 py-1.5 text-sm font-medium text-ink-800">
                Remove last
              </button>
            )}
          </div>

          <div className="grid gap-2 sm:grid-cols-3">
            <select aria-label="Supplier" value={supplier} onChange={(e) => setSupplier(e.target.value)} className={field}>
              <option value="">No supplier</option>
              {suppliers.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
            <input aria-label="Invoice number" placeholder="Invoice no." value={invoice}
              onChange={(e) => setInvoice(e.target.value)} className={field} />
            <input aria-label="Tax in rupees" inputMode="decimal" placeholder="₹ tax" value={taxRupees}
              onChange={(e) => setTaxRupees(e.target.value)} className={`tabular ${field}`} />
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-ink-100 pt-3">
            <span className="text-sm text-ink-600">
              Goods <Money paise={subtotalPaise} />
              {taxPaise > 0 && <> · tax <Money paise={taxPaise} /></>}
              {' · '}<span className="font-semibold text-ink-900"><Money paise={subtotalPaise + taxPaise} /></span>
            </span>
            <button type="button" disabled={busy || !ready} onClick={submitDelivery}
              className="pressable rounded-lg bg-[var(--action)] px-4 py-2 text-sm font-semibold text-[var(--on-action)] disabled:opacity-40">
              Record delivery
            </button>
          </div>
        </div>
      </Card>

      <Card title="Record wastage">
        <div className="space-y-3">
          <p className="text-sm text-ink-500">
            Takes it off the shelf and values it at what that stock cost, so the
            month&rsquo;s wastage is a rupee figure and not just a feeling.
          </p>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            <select aria-label="Wasted ingredient" value={wIngId}
              onChange={(e) => {
                setWIng(e.target.value);
                const ing = ingredients.find((x) => x.ingredient_id === e.target.value);
                if (ing) setWUnit(ing.unit_code);
              }}
              className={`col-span-2 ${field}`}>
              {ingredients.map((ing) => (
                <option key={ing.ingredient_id} value={ing.ingredient_id}>{ing.name}</option>
              ))}
            </select>
            <input aria-label="Wasted quantity" inputMode="decimal" placeholder="Qty" value={wQty}
              onChange={(e) => setWQty(e.target.value)} className={`tabular ${field}`} />
            <select aria-label="Wastage unit" value={wUnitCode} onChange={(e) => setWUnit(e.target.value)} className={field}>
              {units.map((u) => <option key={u} value={u}>{u}</option>)}
            </select>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {WASTE_KINDS.map((k) => (
              <button key={k} type="button" onClick={() => setWKind(k)} aria-pressed={wKind === k}
                className={`pressable rounded-full px-3 py-1 text-xs font-medium capitalize ring-1 ${
                  wKind === k ? 'bg-[var(--action)] text-[var(--on-action)] ring-transparent'
                              : 'surface text-ink-700 ring-ink-300'}`}>
                {k}
              </button>
            ))}
          </div>
          <input aria-label="Reason" placeholder="What happened?" value={wReason}
            onChange={(e) => setWReason(e.target.value)} className={`w-full ${field}`} />
          <div className="flex items-center justify-between gap-3">
            {/* The reason is required by the function, so saying so here is
                kinder than letting the database say it. */}
            {!wReason.trim() && <Pill tone="warn">A reason is needed</Pill>}
            <button type="button" disabled={busy || !branch || !wIngId || !wReason.trim() || !(Number(wQty) > 0)}
              onClick={submitWastage}
              className="pressable ml-auto rounded-lg bg-[var(--action)] px-4 py-2 text-sm font-semibold text-[var(--on-action)] disabled:opacity-40">
              Record wastage
            </button>
          </div>
        </div>
      </Card>
    </>
  );
}
