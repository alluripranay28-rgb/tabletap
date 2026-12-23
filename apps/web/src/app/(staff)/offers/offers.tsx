'use client';

import { useCallback, useState } from 'react';
import { createClient } from '@/lib/supabase/client';
import { Card, EmptyState, Money, Pill } from '@/components/ui';

export type OfferRow = {
  id: string; name: string; description: string | null; code: string | null;
  discount_kind: 'percent' | 'flat'; percent_bp: number | null; flat_paise: number | null;
  max_discount_paise: number | null; min_order_paise: number; applies_to: string;
  starts_at: string | null; ends_at: string | null; active_days: number[];
  usage_limit_total: number | null; usage_count: number; is_active: boolean;
};
export type CouponRow = {
  id: string; code: string; offer_id: string | null; max_redemptions: number;
  redemption_count: number; valid_until: string | null; is_active: boolean;
};
export type ProgramRow = {
  id: string; name: string; earn_rate_per_rupee_cp: number; redeem_value_paise: number;
  min_redeem_points: number; points_expiry_days: number | null; is_active: boolean;
};
export type BalanceRow = {
  customer_id: string; customer_name: string | null; customer_phone: string | null;
  points_balance: number; last_activity: string;
};

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const field =
  'rounded-lg border border-ink-300 surface px-3 py-2 text-sm text-ink-900 outline-none focus:border-ink-500';

/** What an offer is worth, said the way the owner set it. */
function worth(o: OfferRow) {
  const base = o.discount_kind === 'percent'
    ? `${(o.percent_bp ?? 0) / 100}%`
    : `₹${((o.flat_paise ?? 0) / 100).toFixed(2)}`;
  const cap = o.max_discount_paise ? ` up to ₹${(o.max_discount_paise / 100).toFixed(2)}` : '';
  const min = o.min_order_paise ? ` on ₹${(o.min_order_paise / 100).toFixed(0)}+` : '';
  return base + cap + min;
}

export function Offers({
  initialOffers, initialCoupons, program: initialProgram, balances, restaurantId,
}: {
  initialOffers: OfferRow[]; initialCoupons: CouponRow[];
  program: ProgramRow | null; balances: BalanceRow[]; restaurantId: string;
}) {
  const [supabase] = useState(createClient);
  const [offers, setOffers] = useState(initialOffers);
  const [coupons, setCoupons] = useState(initialCoupons);
  const [program, setProgram] = useState(initialProgram);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    const [o, c, p] = await Promise.all([
      supabase.from('offers').select('*').order('created_at', { ascending: false }),
      supabase.from('coupons')
        .select('id, code, offer_id, max_redemptions, redemption_count, valid_until, is_active')
        .order('created_at', { ascending: false }).limit(50),
      supabase.from('loyalty_programs').select('*').order('created_at'),
    ]);
    if (o.data) setOffers(o.data as OfferRow[]);
    if (c.data) setCoupons(c.data as CouponRow[]);
    if (p.data) setProgram((p.data as ProgramRow[])[0] ?? null);
  }, [supabase]);

  const write = useCallback(
    async (work: () => PromiseLike<{ error: { message: string } | null }>, success: string) => {
      setBusy(true); setError(null); setNote(null);
      const { error: failure } = await work();
      if (failure) setError(failure.message);
      else { await refresh(); setNote(success); }
      setBusy(false);
    },
    [refresh],
  );

  return (
    <div className="space-y-4">
      <h1 className="text-lg font-semibold text-ink-900">Offers and points</h1>

      {error && <p role="alert" className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}
      {note && <p role="status" className="rounded-md bg-emerald-50 px-3 py-2 text-sm text-emerald-800">{note}</p>}

      <Card title="Offers">
        {offers.length === 0 ? (
          <EmptyState
            title="No offers yet"
            body="An offer is a rule — what comes off, on what, and when. A voucher carries one to a guest."
          />
        ) : (
          <ul className="divide-y divide-ink-100">
            {offers.map((o) => (
              <li key={o.id} className="animate-rise flex flex-wrap items-center gap-x-3 gap-y-1 py-3">
                <span className="font-medium text-ink-900">{o.name}</span>
                {o.code && <code className="rounded bg-ink-100 px-1.5 py-0.5 text-xs tracking-wide text-ink-700">{o.code}</code>}
                <span className="text-sm text-ink-600">{worth(o)}</span>
                {o.active_days.length < 7 && (
                  <span className="text-xs text-ink-500">{o.active_days.map((d) => DAYS[d]).join(' ')}</span>
                )}
                {o.ends_at && new Date(o.ends_at) < new Date() && <Pill tone="warn">expired</Pill>}
                {!o.is_active && <Pill tone="warn">off</Pill>}
                <span className="ml-auto text-xs tabular text-ink-500">
                  used {o.usage_count}{o.usage_limit_total ? ` of ${o.usage_limit_total}` : ''}
                </span>
                <button
                  type="button" disabled={busy}
                  onClick={() => write(
                    () => supabase.from('offers').update({ is_active: !o.is_active }).eq('id', o.id),
                    o.is_active ? `${o.name} switched off.` : `${o.name} is running.`,
                  )}
                  className="pressable rounded-lg border border-ink-300 px-3 py-1 text-xs font-medium text-ink-800 disabled:opacity-40"
                >
                  {o.is_active ? 'Switch off' : 'Switch on'}
                </button>
              </li>
            ))}
          </ul>
        )}

        <form
          className="mt-4 grid gap-2 border-t border-ink-100 pt-4 sm:grid-cols-6"
          onSubmit={(e) => {
            e.preventDefault();
            const f = new FormData(e.currentTarget);
            const kind = String(f.get('kind'));
            const value = Number(f.get('value')) || 0;
            if (!String(f.get('name')).trim() || value <= 0) return;
            void write(
              () => supabase.from('offers').insert({
                restaurant_id: restaurantId,
                name: String(f.get('name')).trim(),
                code: String(f.get('code') ?? '').trim().toUpperCase() || null,
                discount_kind: kind,
                // A percentage is carried in basis points like every other
                // rate here, and an amount in paise. Neither is a float.
                percent_bp: kind === 'percent' ? Math.round(value * 100) : null,
                flat_paise: kind === 'flat' ? Math.round(value * 100) : null,
                min_order_paise: Math.round((Number(f.get('min')) || 0) * 100),
              }),
              'Offer created.',
            );
            e.currentTarget.reset();
          }}
        >
          <input name="name" required placeholder="Diwali 20" className={`sm:col-span-2 ${field}`} aria-label="Offer name" />
          <input name="code" placeholder="CODE" className={`${field} uppercase`} aria-label="Public code" />
          <select name="kind" defaultValue="percent" className={field} aria-label="Discount kind">
            <option value="percent">percent</option>
            <option value="flat">₹ off</option>
          </select>
          <input name="value" required inputMode="decimal" placeholder="20" className={`tabular ${field}`} aria-label="Value" />
          <input name="min" inputMode="decimal" placeholder="min ₹" className={`tabular ${field}`} aria-label="Minimum order" />
          <button type="submit" disabled={busy}
            className="pressable rounded-lg bg-[var(--action)] px-4 py-2 text-sm font-semibold text-[var(--on-action)] disabled:opacity-40 sm:col-span-6">
            Create the offer
          </button>
        </form>
      </Card>

      <Card title="Vouchers">
        {coupons.length === 0 ? (
          <p className="text-sm text-ink-500">No vouchers issued.</p>
        ) : (
          <ul className="divide-y divide-ink-100">
            {coupons.map((c) => {
              const spent = c.redemption_count >= c.max_redemptions;
              return (
                <li key={c.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2 text-sm">
                  <code className="rounded bg-ink-100 px-1.5 py-0.5 tracking-wide text-ink-800">{c.code}</code>
                  <span className="text-ink-600">
                    {offers.find((o) => o.id === c.offer_id)?.name ?? 'no offer behind it'}
                  </span>
                  {spent && <Pill tone="warn">used up</Pill>}
                  <span className="ml-auto tabular text-xs text-ink-500">
                    {c.redemption_count} of {c.max_redemptions}
                  </span>
                </li>
              );
            })}
          </ul>
        )}

        <form
          className="mt-4 grid gap-2 border-t border-ink-100 pt-4 sm:grid-cols-4"
          onSubmit={(e) => {
            e.preventDefault();
            const f = new FormData(e.currentTarget);
            const code = String(f.get('code') ?? '').trim().toUpperCase();
            const offerId = String(f.get('offer') ?? '');
            if (!code || !offerId) return;
            void write(
              () => supabase.from('coupons').insert({
                restaurant_id: restaurantId, offer_id: offerId, code,
                max_redemptions: Number(f.get('uses')) || 1,
              }),
              `${code} issued.`,
            );
            e.currentTarget.reset();
          }}
        >
          <input name="code" required placeholder="VOUCHER CODE" className={`${field} uppercase`} aria-label="Voucher code" />
          <select name="offer" required defaultValue="" className={`sm:col-span-2 ${field}`} aria-label="Offer behind it">
            <option value="" disabled>Which offer?</option>
            {offers.filter((o) => o.is_active).map((o) => (
              <option key={o.id} value={o.id}>{o.name}</option>
            ))}
          </select>
          <input name="uses" type="number" min={1} defaultValue={1} className={`tabular ${field}`} aria-label="How many uses" />
          <button type="submit" disabled={busy || offers.length === 0}
            className="pressable rounded-lg bg-[var(--action)] px-4 py-2 text-sm font-semibold text-[var(--on-action)] disabled:opacity-40 sm:col-span-4">
            Issue the voucher
          </button>
        </form>
      </Card>

      <Card title="Points">
        {program ? (
          <div className="space-y-2 text-sm">
            <p className="text-ink-700">
              <span className="font-medium text-ink-900">{program.name}</span> ·{' '}
              {program.earn_rate_per_rupee_cp / 100} point a rupee · each point is worth{' '}
              <Money paise={program.redeem_value_paise} /> · at least {program.min_redeem_points} to redeem
            </p>
            <button
              type="button" disabled={busy}
              onClick={() => write(
                () => supabase.from('loyalty_programs').update({ is_active: !program.is_active }).eq('id', program.id),
                program.is_active ? 'Points paused.' : 'Points running.',
              )}
              className="pressable rounded-lg border border-ink-300 px-3 py-1.5 text-sm font-medium text-ink-800 disabled:opacity-40"
            >
              {program.is_active ? 'Pause points' : 'Start points'}
            </button>
          </div>
        ) : (
          <form
            className="grid gap-2 sm:grid-cols-4"
            onSubmit={(e) => {
              e.preventDefault();
              const f = new FormData(e.currentTarget);
              void write(
                () => supabase.from('loyalty_programs').insert({
                  restaurant_id: restaurantId,
                  name: String(f.get('name')).trim() || 'Regulars',
                  // Hundredths of a point per rupee, so "half a point a
                  // rupee" is expressible without a float anywhere.
                  earn_rate_per_rupee_cp: Math.round((Number(f.get('earn')) || 1) * 100),
                  redeem_value_paise: Math.round((Number(f.get('worth')) || 0.1) * 100),
                  min_redeem_points: Number(f.get('min')) || 100,
                }),
                'Points programme started.',
              );
            }}
          >
            <input name="name" placeholder="Regulars" className={field} aria-label="Programme name" />
            <input name="earn" inputMode="decimal" defaultValue="1" className={`tabular ${field}`} aria-label="Points earned per rupee" />
            <input name="worth" inputMode="decimal" defaultValue="0.10" className={`tabular ${field}`} aria-label="Rupee value of a point" />
            <input name="min" type="number" defaultValue={100} className={`tabular ${field}`} aria-label="Minimum points to redeem" />
            <p className="text-xs text-ink-500 sm:col-span-4">
              Points a rupee · what one point is worth in rupees · the fewest that can be redeemed.
            </p>
            <button type="submit" disabled={busy}
              className="pressable rounded-lg bg-[var(--action)] px-4 py-2 text-sm font-semibold text-[var(--on-action)] disabled:opacity-40 sm:col-span-4">
              Start the programme
            </button>
          </form>
        )}

        {balances.length > 0 && (
          <ul className="mt-4 divide-y divide-ink-100 border-t border-ink-100 pt-2">
            {balances.map((b) => (
              <li key={b.customer_id} className="flex items-center gap-3 py-2 text-sm">
                <span className="text-ink-900">{b.customer_name ?? b.customer_phone ?? 'Guest'}</span>
                <span className="ml-auto tabular font-medium text-ink-900">{b.points_balance}</span>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}
