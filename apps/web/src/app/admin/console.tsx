'use client';

import { useCallback, useMemo, useState } from 'react';
import { formatPaise, parseRupeesToPaise } from '@tabletap/shared';
import { createClient } from '@/lib/supabase/client';
import { Card, Money, Pill } from '@/components/ui';
import { FeatureOverrides } from './feature-overrides';
import { PlanBuilder, type FeatureFlagRow, type PlanCatalogueRow } from './plan-builder';

export type OverviewRow = {
  restaurant_id: string;
  name: string;
  slug: string;
  is_active: boolean;
  subscription_status: string | null;
  plan_name: string | null;
  billing_period: string | null;
  period_price_paise: number | null;
  trial_ends_at: string | null;
  current_period_end: string | null;
  branch_count: number;
  table_count: number;
  staff_count: number;
  orders_last_30d: number;
  outstanding_saas_paise: number;
};

export type PlanRow = {
  id: string;
  code: string;
  name: string;
  price_monthly_paise: number | null;
  price_annual_paise: number | null;
  trial_days: number;
  max_branches: number | null;
  max_tables: number | null;
  max_staff: number | null;
  visibility: string;
  is_active: boolean;
  sort_order: number;
};

export type InvoiceRow = {
  id: string;
  restaurant_id: string;
  invoice_number: string;
  due_on: string;
  period_start: string;
  period_end: string;
  total_paise: number;
  amount_paid_paise: number;
  status: string;
};

export type HealthRow = {
  restaurant_id: string;
  integration_kind: string;
  subject_id: string | null;
  status: string;
  detail: string | null;
  checked_at: string;
};

export type JobRunRow = {
  id: number;
  job_name: string;
  started_at: string;
  outcome: string;
  affected: number;
  error_message: string | null;
};

type Props = {
  overview: OverviewRow[];
  planCatalogue: PlanCatalogueRow[];
  features: FeatureFlagRow[];
  plans: PlanRow[];
  invoices: InvoiceRow[];
  jobRuns: JobRunRow[];
  health: HealthRow[];
  /**
   * Which of this console's cards to draw. The platform screen shows its
   * sections as tabs, and these cards belong to three different ones, but
   * they share the busy flag, the message line and the call() that talks to
   * the database — so rather than tear them into three components that
   * would each need their own copy of all that, the console is mounted once
   * per tab and shows the cards that tab is for.
   */
  show?: 'all' | 'restaurants' | 'billing' | 'health';
};

/**
 * The platform console (requirements 54–61).
 *
 * Every write here is an RPC that checks `app.is_platform_admin()` for
 * itself. An owner who navigates to this URL sees empty lists rather than a
 * permission error, because the policies return no rows — the boundary is the
 * database's, and this screen does not duplicate it.
 */
export function AdminConsole({
  overview,
  plans,
  invoices,
  jobRuns,
  health,
  planCatalogue,
  features,
  show = 'all',
}: Props) {
  const supabase = useMemo(() => createClient(), []);
  const [rows, setRows] = useState(overview);
  const [bills, setBills] = useState(invoices);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ tone: 'ok' | 'bad'; text: string } | null>(null);

  const refresh = useCallback(async () => {
    const [o, i] = await Promise.all([
      supabase.from('v_platform_overview').select('*').order('onboarded_at', { ascending: false }),
      supabase
        .from('subscription_invoices')
        .select('id, restaurant_id, invoice_number, due_on, period_start, period_end, total_paise, amount_paid_paise, status')
        .in('status', ['issued', 'partially_paid'])
        .order('due_on'),
    ]);
    if (o.data) setRows(o.data as OverviewRow[]);
    if (i.data) setBills(i.data as InvoiceRow[]);
  }, [supabase]);

  const call = useCallback(
    async (fn: string, args: Record<string, unknown>, success: string) => {
      setBusy(true);
      setMessage(null);
      const { data, error } = await supabase.rpc(fn, args);
      if (error) {
        setMessage({ tone: 'bad', text: error.message });
      } else {
        const result = (data ?? {}) as { created?: boolean; message?: string; note?: string };
        if (result.created === false) {
          setMessage({ tone: 'bad', text: result.message ?? 'Refused.' });
        } else {
          setMessage({ tone: 'ok', text: result.note ? `${success} ${result.note}` : success });
        }
        await refresh();
      }
      setBusy(false);
    },
    [supabase, refresh],
  );

  const failedJobs = jobRuns.filter((j) => j.outcome === 'failed');
  const lastRunByJob = new Map<string, JobRunRow>();
  for (const run of jobRuns) if (!lastRunByJob.has(run.job_name)) lastRunByJob.set(run.job_name, run);

  return (
    <div className="space-y-6">
      {message ? (
        <p
          role="alert"
          className={`rounded-md px-3 py-2 text-sm ${
            message.tone === 'ok' ? 'bg-green-50 text-green-800' : 'bg-red-50 text-red-700'
          }`}
        >
          {message.text}
        </p>
      ) : null}

      {(show === 'all' || show === 'restaurants') && (
      <Onboard
        plans={plans}
        busy={busy}
        onCreate={(args) => call('onboard_restaurant', args, 'Restaurant created.')}
      />
      )}

      {(show === 'all' || show === 'restaurants') && (
      <Card title="Restaurants">
        <ul className="divide-y divide-ink-100">
          {rows.map((row) => (
            <RestaurantRow
              key={row.restaurant_id}
              row={row}
              plans={plans}
              busy={busy}
              onSuspend={(reason) =>
                call(
                  'set_restaurant_suspended',
                  { p_restaurant_id: row.restaurant_id, p_suspended: row.is_active, p_reason: reason },
                  row.is_active ? 'Suspended.' : 'Restored.',
                )
              }
              onChangePlan={(code, period, negotiated, reason) =>
                call(
                  'change_subscription_plan',
                  {
                    p_restaurant_id: row.restaurant_id,
                    p_plan_code: code,
                    p_billing_period: period,
                    p_negotiated_paise: negotiated,
                    p_reason: reason,
                  },
                  'Plan changed.',
                )
              }
            />
          ))}
        </ul>
      </Card>
      )}

      {(show === 'all' || show === 'billing') && (
      <Card title="Unpaid subscription invoices">
        {bills.length === 0 ? (
          <p className="text-sm text-ink-500">Nothing outstanding.</p>
        ) : (
          <ul className="divide-y divide-ink-100">
            {bills.map((bill) => (
              <InvoiceLine
                key={bill.id}
                bill={bill}
                restaurant={rows.find((r) => r.restaurant_id === bill.restaurant_id)?.name ?? '—'}
                busy={busy}
                onSettle={(amount, reference) =>
                  call(
                    'settle_subscription_invoice',
                    { p_invoice_id: bill.id, p_amount_paise: amount, p_reference: reference },
                    'Payment recorded.',
                  )
                }
              />
            ))}
          </ul>
        )}
      </Card>
      )}

      {/*
        The runner's own health. A sweep that is not running looks exactly
        like a sweep with nothing to do from every other table, so this is the
        only place the difference shows.
      */}
      {(show === 'all' || show === 'health') && (
      <Card title="Scheduled work">
        {failedJobs.length > 0 ? (
          <p className="mb-2 rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">
            {failedJobs.length} failed run{failedJobs.length === 1 ? '' : 's'} in the last 50.
          </p>
        ) : null}
        {lastRunByJob.size === 0 ? (
          <p className="text-sm text-amber-700">
            No job has ever run. Is the worker started? Nothing in modules 15, 33, 50, 58 or 59
            happens without it.
          </p>
        ) : (
          <ul className="space-y-1 text-sm">
            {[...lastRunByJob.values()].map((run) => (
              <li key={run.job_name} className="flex flex-wrap items-baseline gap-2">
                <span className="flex-1 font-mono text-xs">{run.job_name}</span>
                <span className="text-xs text-ink-400">{ago(run.started_at)}</span>
                {run.outcome === 'failed' ? (
                  <Pill tone="danger">{run.error_message ?? 'failed'}</Pill>
                ) : (
                  <Pill tone="neutral">{run.affected} affected</Pill>
                )}
              </li>
            ))}
          </ul>
        )}
      </Card>
      )}

      {/*
        Every integration, judged from the evidence the database already
        holds rather than from a probe. A probe answers "can I reach the
        vendor this instant"; the owner's question is "are my guests getting
        their messages", and the queue answers that better than a ping does.
      */}
      {(show === 'all' || show === 'health') && (
      <Card title="Integrations">
        {health.length === 0 ? (
          <p className="text-sm text-ink-500">
            Nothing to judge yet. The health sweep writes a row per connected integration every
            five minutes.
          </p>
        ) : (
          <ul className="space-y-1 text-sm">
            {health.map((h) => (
              <li
                key={`${h.integration_kind}:${h.subject_id ?? 'all'}`}
                className="flex flex-wrap items-baseline gap-2"
              >
                <span className="flex-1 font-mono text-xs">{h.integration_kind}</span>
                <span className="flex-[2] text-xs text-ink-600">{h.detail}</span>
                <span className="text-xs text-ink-400">{ago(h.checked_at)}</span>
                <Pill
                  tone={h.status === 'ok' ? 'success' : h.status === 'degraded' ? 'warn' : 'danger'}
                >
                  {h.status}
                </Pill>
              </li>
            ))}
          </ul>
        )}
      </Card>
      )}

      {(show === 'all' || show === 'billing') && (
      <PlanBuilder
        plans={planCatalogue}
        features={features}
        busy={busy}
        onSave={(args) => call('upsert_plan', args, 'Plan saved.')}
        onSetFeature={(code, key, enabled) =>
          call(
            'set_plan_feature',
            { p_plan_code: code, p_feature_key: key, p_enabled: enabled },
            enabled ? 'Added to the plan.' : 'Taken off the plan.',
          )
        }
        onSetActive={(code, active) =>
          call(
            'set_plan_active',
            { p_plan_code: code, p_active: active },
            active ? 'Back on sale.' : 'Retired.',
          )
        }
      />
      )}
    </div>
  );
}

function RestaurantRow({
  row,
  plans,
  busy,
  onSuspend,
  onChangePlan,
}: {
  row: OverviewRow;
  plans: PlanRow[];
  busy: boolean;
  onSuspend: (reason: string) => void;
  onChangePlan: (code: string, period: string, negotiated: number | null, reason: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [planCode, setPlanCode] = useState(
    plans.find((p) => p.name === row.plan_name)?.code ?? plans[0]?.code ?? '',
  );
  const [period, setPeriod] = useState(row.billing_period ?? 'monthly');
  const [negotiated, setNegotiated] = useState(
    row.period_price_paise === null ? '' : formatPaise(row.period_price_paise, { symbol: false }),
  );

  return (
    <li className="py-2">
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" onClick={() => setOpen((v) => !v)} className="min-w-0 flex-1 text-left">
          <span className="font-medium">{row.name}</span>
          <span className="ml-2 font-mono text-xs text-ink-400">{row.slug}</span>
        </button>
        <Pill tone={statusTone(row.subscription_status)}>{row.subscription_status ?? 'none'}</Pill>
        {!row.is_active ? <Pill tone="danger">Suspended</Pill> : null}
        <span className="text-xs text-ink-400">
          {row.branch_count}br · {row.staff_count}st · {row.orders_last_30d} orders/30d
        </span>
        {Number(row.outstanding_saas_paise) > 0 ? (
          <Pill tone="warn">
            <Money paise={Number(row.outstanding_saas_paise)} /> due
          </Pill>
        ) : null}
      </div>

      {open ? (
        <div className="mt-2 space-y-3 rounded-md bg-ink-50 p-3">
          <div className="flex flex-wrap items-end gap-2">
            <label className="w-40">
              <span className="mb-1 block text-xs text-ink-500">Plan</span>
              <select
                value={planCode}
                onChange={(e) => setPlanCode(e.target.value)}
                className="w-full rounded-md border border-ink-300 px-2 py-1.5 text-sm"
              >
                {plans.map((p) => (
                  <option key={p.id} value={p.code}>
                    {p.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="w-36">
              <span className="mb-1 block text-xs text-ink-500">Billed</span>
              <select
                value={period}
                onChange={(e) => setPeriod(e.target.value)}
                className="w-full rounded-md border border-ink-300 px-2 py-1.5 text-sm"
              >
                {['monthly', 'quarterly', 'half_yearly', 'annual', 'lifetime', 'complimentary'].map(
                  (p) => (
                    <option key={p} value={p}>
                      {p.replace('_', ' ')}
                    </option>
                  ),
                )}
              </select>
            </label>
            <label className="w-36">
              <span className="mb-1 block text-xs text-ink-500">Agreed price ₹</span>
              <input
                value={negotiated}
                onChange={(e) => setNegotiated(e.target.value)}
                inputMode="decimal"
                placeholder="plan price"
                className="w-full rounded-md border border-ink-300 px-2 py-1.5 text-sm"
              />
            </label>
            <button
              type="button"
              disabled={busy || !planCode}
              onClick={() =>
                onChangePlan(
                  planCode,
                  period,
                  negotiated.trim() ? parseRupeesToPaise(negotiated) : null,
                  reason.trim(),
                )
              }
              className="pressable rounded-md bg-[var(--action)] px-3 py-1.5 text-sm text-[var(--on-action)] disabled:opacity-40"
            >
              Change plan
            </button>
          </div>

          <div className="flex flex-wrap items-end gap-2">
            <label className="min-w-0 flex-1">
              <span className="mb-1 block text-xs text-ink-500">
                Reason {row.is_active ? '(required to suspend)' : ''}
              </span>
              <input
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                className="w-full rounded-md border border-ink-300 px-2 py-1.5 text-sm"
              />
            </label>
            <button
              type="button"
              disabled={busy || (row.is_active && reason.trim().length === 0)}
              onClick={() => onSuspend(reason.trim())}
              className="rounded-md border border-ink-300 px-3 py-1.5 text-sm disabled:opacity-40"
            >
              {row.is_active ? 'Suspend' : 'Restore'}
            </button>
          </div>
          <p className="text-xs text-ink-500">
            Suspending switches the restaurant off for its own staff and guests. A plan change
            applies from the next period — the current one keeps the price it was invoiced at.
          </p>

          {/* An override belongs to the restaurant, not to the plan, which is
              the whole point of it: it changes one customer's terms without
              touching what anyone else was sold. */}
          <FeatureOverrides
            restaurantId={row.restaurant_id}
            restaurantName={row.name}
            planName={row.plan_name}
          />
        </div>
      ) : null}
    </li>
  );
}

function InvoiceLine({
  bill,
  restaurant,
  busy,
  onSettle,
}: {
  bill: InvoiceRow;
  restaurant: string;
  busy: boolean;
  onSettle: (amount: number, reference: string) => void;
}) {
  const outstanding = Number(bill.total_paise) - Number(bill.amount_paid_paise);
  const [amount, setAmount] = useState(formatPaise(outstanding, { symbol: false }));
  const [reference, setReference] = useState('');

  return (
    <li className="flex flex-wrap items-center gap-2 py-2 text-sm">
      <span className="font-mono text-xs text-ink-400">{bill.invoice_number}</span>
      <span className="min-w-0 flex-1">{restaurant}</span>
      <span className="text-xs text-ink-400">due {day(bill.due_on)}</span>
      <Money paise={outstanding} />
      <input
        value={amount}
        onChange={(e) => setAmount(e.target.value)}
        inputMode="decimal"
        className="w-24 rounded-md border border-ink-300 px-2 py-1 text-sm"
        aria-label="Amount received"
      />
      <input
        value={reference}
        onChange={(e) => setReference(e.target.value)}
        placeholder="UTR"
        className="w-28 rounded-md border border-ink-300 px-2 py-1 text-sm"
        aria-label="Payment reference"
      />
      <button
        type="button"
        disabled={busy}
        onClick={() => {
          const paise = parseRupeesToPaise(amount);
          if (paise !== null) onSettle(paise, reference.trim());
        }}
        className="pressable rounded-md bg-[var(--action)] px-3 py-1 text-sm text-[var(--on-action)] disabled:opacity-40"
      >
        Record
      </button>
    </li>
  );
}

function Onboard({
  plans,
  busy,
  onCreate,
}: {
  plans: PlanRow[];
  busy: boolean;
  onCreate: (args: Record<string, unknown>) => void;
}) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [slug, setSlug] = useState('');
  const [owner, setOwner] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [city, setCity] = useState('');
  const [branch, setBranch] = useState('Main');
  const [planCode, setPlanCode] = useState(plans[0]?.code ?? '');
  const [period, setPeriod] = useState('monthly');

  if (!open) {
    return (
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="pressable rounded-md bg-[var(--action)] px-3 py-1.5 text-sm text-[var(--on-action)]"
      >
        Onboard a restaurant
      </button>
    );
  }

  return (
    <Card title="New restaurant">
      <form
        className="space-y-2"
        onSubmit={(e) => {
          e.preventDefault();
          onCreate({
            p_name: name.trim(),
            p_slug: slug.trim().toLowerCase(),
            p_owner_name: owner.trim(),
            p_owner_email: email.trim().toLowerCase(),
            p_plan_code: planCode,
            p_branch_name: branch.trim() || 'Main',
            p_billing_period: period,
            p_owner_phone: phone.trim() || null,
            p_city: city.trim() || null,
          });
          setOpen(false);
        }}
      >
        <div className="grid gap-2 sm:grid-cols-2">
          <Text
            label="Restaurant name"
            value={name}
            onChange={(v) => {
              setName(v);
              // The slug goes in every QR URL, so it is suggested rather than
              // left for someone to invent under time pressure.
              if (!slug) {
                setSlug(
                  v
                    .toLowerCase()
                    .replace(/[^a-z0-9]+/g, '-')
                    .replace(/^-+|-+$/g, '')
                    .slice(0, 50),
                );
              }
            }}
          />
          <Text
            label="Address in QR links"
            value={slug}
            onChange={setSlug}
            hint="lowercase letters, numbers and hyphens"
          />
          <Text label="Owner's name" value={owner} onChange={setOwner} />
          <Text label="Owner's email" value={email} onChange={setEmail} />
          <Text label="Owner's phone" value={phone} onChange={setPhone} />
          <Text label="City" value={city} onChange={setCity} />
          <Text label="First branch" value={branch} onChange={setBranch} />
          <label className="block">
            <span className="mb-1 block text-xs text-ink-500">Plan</span>
            <select
              value={planCode}
              onChange={(e) => setPlanCode(e.target.value)}
              className="w-full rounded-md border border-ink-300 px-2 py-1.5 text-sm"
            >
              {plans.map((p) => (
                <option key={p.id} value={p.code}>
                  {p.name}
                  {p.trial_days > 0 ? ` · ${p.trial_days}-day trial` : ''}
                </option>
              ))}
            </select>
          </label>
          <label className="block">
            <span className="mb-1 block text-xs text-ink-500">Billed</span>
            <select
              value={period}
              onChange={(e) => setPeriod(e.target.value)}
              className="w-full rounded-md border border-ink-300 px-2 py-1.5 text-sm"
            >
              {['monthly', 'quarterly', 'half_yearly', 'annual', 'lifetime', 'complimentary'].map((p) => (
                <option key={p} value={p}>
                  {p.replace('_', ' ')}
                </option>
              ))}
            </select>
          </label>
        </div>

        <p className="text-xs text-ink-500">
          This creates the restaurant, its first branch, the owner&apos;s staff row, the
          subscription and the guest service buttons in one go. The owner still needs a login —
          create it in Auth and link it from the staff screen.
        </p>

        <div className="flex gap-2">
          <button
            type="submit"
            disabled={busy || !name.trim() || !slug.trim() || !email.trim() || !planCode}
            className="pressable rounded-md bg-[var(--action)] px-3 py-1.5 text-sm text-[var(--on-action)] disabled:opacity-40"
          >
            Create
          </button>
          <button
            type="button"
            onClick={() => setOpen(false)}
            className="rounded-md border border-ink-300 px-3 py-1.5 text-sm"
          >
            Cancel
          </button>
        </div>
      </form>
    </Card>
  );
}

function Text({
  label,
  value,
  onChange,
  hint,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  hint?: string;
}) {
  return (
    <label className="block">
      <span className="mb-1 block text-xs text-ink-500">{label}</span>
      <input
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="w-full rounded-md border border-ink-300 px-2 py-1.5 text-sm"
      />
      {hint ? <span className="mt-0.5 block text-xs text-ink-400">{hint}</span> : null}
    </label>
  );
}

function statusTone(status: string | null): 'success' | 'info' | 'warn' | 'danger' | 'neutral' {
  switch (status) {
    case 'active':
      return 'success';
    case 'trialing':
      return 'info';
    case 'past_due':
    case 'grace':
      return 'warn';
    case 'suspended':
      return 'danger';
    default:
      return 'neutral';
  }
}

function day(iso: string): string {
  return new Date(iso).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
}

function ago(iso: string): string {
  const minutes = Math.round((Date.now() - new Date(iso).getTime()) / 60_000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  return `${Math.round(hours / 24)} d ago`;
}
