'use client';

import { useState } from 'react';
import { formatPaise, parseRupeesToPaise } from '@tabletap/shared';
import { Card, Money, Pill } from '@/components/ui';

export type PlanCatalogueRow = {
  plan_id: string;
  code: string;
  name: string;
  description: string | null;
  price_monthly_paise: number | null;
  price_quarterly_paise: number | null;
  price_half_yearly_paise: number | null;
  price_annual_paise: number | null;
  price_lifetime_paise: number | null;
  setup_fee_paise: number;
  trial_days: number;
  max_branches: number | null;
  max_tables: number | null;
  max_staff: number | null;
  max_menu_items: number | null;
  visibility: string;
  is_active: boolean;
  sort_order: number;
  subscriptions: number;
  features: string[];
  monthly_equivalent_paise: number | null;
};

export type FeatureFlagRow = {
  key: string;
  label: string;
  category: string;
  is_core: boolean;
};

/**
 * The plan builder (requirement 56).
 *
 * The thing this screen is mostly about is what it *refuses*. A plan with
 * restaurants on it may be renamed and have its limits raised, but a price
 * change or a tightened limit is blocked by the database — editing a plan
 * underneath the people who agreed to it is not a product decision, it is a
 * silent repricing. The screen shows the subscriber count on every plan so
 * that refusal is never a surprise, and says what to do instead.
 */
export function PlanBuilder({
  plans,
  features,
  busy,
  onSave,
  onSetFeature,
  onSetActive,
}: {
  plans: PlanCatalogueRow[];
  features: FeatureFlagRow[];
  busy: boolean;
  onSave: (args: Record<string, unknown>) => void;
  onSetFeature: (code: string, key: string, enabled: boolean) => void;
  onSetActive: (code: string, active: boolean) => void;
}) {
  const [editing, setEditing] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);

  return (
    <Card title="Plans">
      <ul className="divide-y divide-neutral-100">
        {plans.map((plan) => (
          <li key={plan.plan_id} className="py-2">
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => setEditing((v) => (v === plan.code ? null : plan.code))}
                className="min-w-0 flex-1 text-left"
              >
                <span className="font-mono text-xs text-neutral-400">{plan.code}</span>
                <span className="ml-2 font-medium">{plan.name}</span>
              </button>

              {plan.trial_days > 0 ? <Pill tone="info">{plan.trial_days}-day trial</Pill> : null}
              {plan.visibility !== 'public' ? <Pill tone="neutral">{plan.visibility}</Pill> : null}
              {!plan.is_active ? <Pill tone="warn">Retired</Pill> : null}

              {/* The number that decides what this plan will let you change. */}
              <Pill tone={plan.subscriptions > 0 ? 'success' : 'neutral'}>
                {plan.subscriptions} on it
              </Pill>

              <span className="text-sm text-neutral-500">
                {plan.monthly_equivalent_paise === null ? (
                  '—'
                ) : (
                  <>
                    <Money paise={plan.monthly_equivalent_paise} />
                    <span className="text-xs">/mo equivalent</span>
                  </>
                )}
              </span>
            </div>

            {editing === plan.code ? (
              <div className="mt-2 space-y-3 rounded-md bg-neutral-50 p-3">
                {plan.subscriptions > 0 ? (
                  <p className="rounded-md bg-amber-50 px-3 py-2 text-xs text-amber-900">
                    {plan.subscriptions} restaurant{plan.subscriptions === 1 ? ' is' : 's are'} on
                    this plan. You can rename it, change what it says, and <strong>raise</strong> a
                    limit. Changing a price or lowering a limit is refused — make a new plan and
                    move them, or set a negotiated price on the restaurant itself.
                  </p>
                ) : null}

                <PlanForm plan={plan} busy={busy} onSave={onSave} />

                <FeatureGrid
                  planCode={plan.code}
                  granted={new Set(plan.features)}
                  features={features}
                  inUse={plan.subscriptions}
                  busy={busy}
                  onSetFeature={onSetFeature}
                />

                <button
                  type="button"
                  disabled={busy}
                  onClick={() => onSetActive(plan.code, !plan.is_active)}
                  className="rounded-md border border-neutral-300 px-3 py-1.5 text-sm disabled:opacity-40"
                >
                  {plan.is_active ? 'Retire this plan' : 'Put it back on sale'}
                </button>
                {plan.is_active ? (
                  <p className="text-xs text-neutral-500">
                    Retiring hides it from new sales. Everyone on it stays, and keeps everything it
                    grants.
                  </p>
                ) : null}
              </div>
            ) : null}
          </li>
        ))}
      </ul>

      {creating ? (
        <div className="mt-3 rounded-md bg-neutral-50 p-3">
          <PlanForm
            plan={null}
            busy={busy}
            onSave={(args) => {
              onSave(args);
              setCreating(false);
            }}
          />
        </div>
      ) : (
        <button
          type="button"
          onClick={() => setCreating(true)}
          className="mt-3 rounded-md bg-neutral-900 px-3 py-1.5 text-sm text-white"
        >
          New plan
        </button>
      )}
    </Card>
  );
}

function PlanForm({
  plan,
  busy,
  onSave,
}: {
  plan: PlanCatalogueRow | null;
  busy: boolean;
  onSave: (args: Record<string, unknown>) => void;
}) {
  const rupees = (paise: number | null) =>
    paise === null ? '' : formatPaise(paise, { symbol: false });

  const [code, setCode] = useState(plan?.code ?? '');
  const [name, setName] = useState(plan?.name ?? '');
  const [description, setDescription] = useState(plan?.description ?? '');
  const [monthly, setMonthly] = useState(rupees(plan?.price_monthly_paise ?? null));
  const [annual, setAnnual] = useState(rupees(plan?.price_annual_paise ?? null));
  const [lifetime, setLifetime] = useState(rupees(plan?.price_lifetime_paise ?? null));
  const [setupFee, setSetupFee] = useState(rupees(plan?.setup_fee_paise ?? 0));
  const [trialDays, setTrialDays] = useState(String(plan?.trial_days ?? 14));
  const [branches, setBranches] = useState(plan?.max_branches?.toString() ?? '');
  const [tables, setTables] = useState(plan?.max_tables?.toString() ?? '');
  const [staff, setStaff] = useState(plan?.max_staff?.toString() ?? '');
  const [items, setItems] = useState(plan?.max_menu_items?.toString() ?? '');
  const [visibility, setVisibility] = useState(plan?.visibility ?? 'public');
  const [sortOrder, setSortOrder] = useState(String(plan?.sort_order ?? 100));
  const [problem, setProblem] = useState<string | null>(null);

  const money = (raw: string) => (raw.trim() ? parseRupeesToPaise(raw) : null);
  const count = (raw: string) => (raw.trim() ? Number(raw) : null);

  return (
    <form
      className="space-y-2"
      onSubmit={(e) => {
        e.preventDefault();
        const m = money(monthly);
        const a = money(annual);
        const l = money(lifetime);
        const fee = money(setupFee) ?? 0;

        if ((monthly.trim() && m === null) || (annual.trim() && a === null) ||
            (lifetime.trim() && l === null) || (setupFee.trim() && money(setupFee) === null)) {
          setProblem('Prices look like 2499 or 2499.50.');
          return;
        }
        if (m === null && a === null && l === null) {
          setProblem('Give at least one price, or the plan cannot be billed at all.');
          return;
        }
        setProblem(null);
        onSave({
          p_code: code.trim().toLowerCase(),
          p_name: name.trim(),
          p_description: description.trim() || null,
          p_price_monthly_paise: m,
          p_price_quarterly_paise: null,
          p_price_half_yearly_paise: null,
          p_price_annual_paise: a,
          p_price_lifetime_paise: l,
          p_setup_fee_paise: fee,
          p_trial_days: Number(trialDays) || 0,
          p_max_branches: count(branches),
          p_max_tables: count(tables),
          p_max_staff: count(staff),
          p_max_menu_items: count(items),
          p_visibility: visibility,
          p_sort_order: Number(sortOrder) || 100,
        });
      }}
    >
      <div className="grid gap-2 sm:grid-cols-3">
        <Field
          label="Code"
          value={code}
          onChange={setCode}
          disabled={plan !== null}
          hint={plan ? 'Fixed — it is quoted in contracts' : 'lowercase, no spaces'}
        />
        <Field label="Name" value={name} onChange={setName} />
        <label className="block">
          <span className="mb-1 block text-xs text-neutral-500">Who can see it</span>
          <select
            value={visibility}
            onChange={(e) => setVisibility(e.target.value)}
            className="w-full rounded-md border border-neutral-300 px-2 py-1.5 text-sm"
          >
            {['public', 'private', 'enterprise'].map((v) => (
              <option key={v} value={v}>
                {v}
              </option>
            ))}
          </select>
        </label>
      </div>

      <Field label="What it is" value={description} onChange={setDescription} />

      <div className="grid gap-2 sm:grid-cols-5">
        <Field label="Monthly ₹" value={monthly} onChange={setMonthly} />
        <Field label="Annual ₹" value={annual} onChange={setAnnual} />
        <Field label="Lifetime ₹" value={lifetime} onChange={setLifetime} />
        <Field label="Setup fee ₹" value={setupFee} onChange={setSetupFee} />
        <Field label="Trial days" value={trialDays} onChange={setTrialDays} />
      </div>

      <div className="grid gap-2 sm:grid-cols-5">
        <Field label="Branches" value={branches} onChange={setBranches} hint="blank = no limit" />
        <Field label="Tables" value={tables} onChange={setTables} />
        <Field label="Staff" value={staff} onChange={setStaff} />
        <Field label="Menu items" value={items} onChange={setItems} />
        <Field label="Order shown" value={sortOrder} onChange={setSortOrder} />
      </div>

      {problem ? <p className="text-xs text-red-600">{problem}</p> : null}

      <button
        type="submit"
        disabled={busy || !code.trim() || !name.trim()}
        className="rounded-md bg-neutral-900 px-3 py-1.5 text-sm text-white disabled:opacity-40"
      >
        {plan ? 'Save plan' : 'Create plan'}
      </button>
    </form>
  );
}

/**
 * Core features are shown, greyed, rather than hidden. Someone building a
 * plan should be able to see that ordering and billing are included without
 * having to know they are not in the list because they are never gated.
 */
function FeatureGrid({
  planCode,
  granted,
  features,
  inUse,
  busy,
  onSetFeature,
}: {
  planCode: string;
  granted: Set<string>;
  features: FeatureFlagRow[];
  inUse: number;
  busy: boolean;
  onSetFeature: (code: string, key: string, enabled: boolean) => void;
}) {
  const categories = [...new Set(features.map((f) => f.category))];

  return (
    <div>
      <p className="mb-1 text-xs font-medium uppercase tracking-wide text-neutral-400">
        What it includes
      </p>
      <div className="space-y-2">
        {categories.map((category) => (
          <div key={category}>
            <p className="text-xs text-neutral-400">{category}</p>
            <ul className="grid gap-1 sm:grid-cols-2">
              {features
                .filter((f) => f.category === category)
                .map((f) => {
                  const on = f.is_core || granted.has(f.key);
                  return (
                    <li key={f.key} className="flex items-center gap-2 text-sm">
                      <button
                        type="button"
                        disabled={busy || f.is_core}
                        title={
                          f.is_core
                            ? 'Always included — ordering, the kitchen screen and billing are never gated'
                            : on && inUse > 0
                              ? `Removing this turns it off for ${inUse} restaurant(s) at once`
                              : undefined
                        }
                        onClick={() => onSetFeature(planCode, f.key, !on)}
                        className={`h-5 w-5 shrink-0 rounded border text-xs disabled:opacity-40 ${
                          on ? 'border-neutral-900 bg-neutral-900 text-white' : 'border-neutral-300'
                        }`}
                        aria-label={`${on ? 'Remove' : 'Add'} ${f.label}`}
                      >
                        {on ? '✓' : ''}
                      </button>
                      <span className={on ? '' : 'text-neutral-400'}>
                        {f.label}
                        {f.is_core ? (
                          <span className="ml-1 text-xs text-neutral-400">always</span>
                        ) : null}
                      </span>
                    </li>
                  );
                })}
            </ul>
          </div>
        ))}
      </div>
    </div>
  );
}

function Field({
  label,
  value,
  onChange,
  hint,
  disabled,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  hint?: string;
  disabled?: boolean;
}) {
  return (
    <label className="block">
      <span className="mb-1 block text-xs text-neutral-500">{label}</span>
      <input
        value={value}
        onChange={(e) => onChange(e.target.value)}
        disabled={disabled}
        className="w-full rounded-md border border-neutral-300 px-2 py-1.5 text-sm disabled:bg-neutral-100 disabled:text-neutral-500"
      />
      {hint ? <span className="mt-0.5 block text-xs text-neutral-400">{hint}</span> : null}
    </label>
  );
}
