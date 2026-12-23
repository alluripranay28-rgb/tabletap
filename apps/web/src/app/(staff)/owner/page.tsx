import Link from 'next/link';
import { createClient } from '@/lib/supabase/server';
import { can, getStaffIdentity } from '@/lib/auth';
import { Card, EmptyState, Money, Stat } from '@/components/ui';
import { Approvals, type ApprovalRow } from './approvals';

export const dynamic = 'force-dynamic';

/** Owner dashboard (modules 37, 47, 66). */
export default async function OwnerPage() {
  const identity = await getStaffIdentity();
  const supabase = await createClient();
  const today = new Date().toISOString().slice(0, 10);

  // The approval queue is the owner's alone — 0028 scopes the read to the
  // asker and to whoever holds approval.decide — so it is fetched only for
  // someone who can act on it rather than shown empty to everyone else.
  const canDecide = identity ? can(identity, 'approval.decide') : false;

  const [{ data: sales }, { data: collections }, { data: topItems }, { data: staff }, { data: approvals }] =
    await Promise.all([
    supabase.from('v_daily_sales').select('*').eq('business_date', today).maybeSingle(),
    supabase.from('v_daily_collections').select('method, collected_paise').eq('business_date', today),
    supabase
      .from('v_item_performance')
      .select('item_name, units_sold, revenue_paise')
      .order('revenue_paise', { ascending: false })
      .limit(8),
    supabase
      .from('v_staff_performance')
      .select('full_name, role, is_on_duty, items_served, requests_handled, avg_response_seconds')
      .order('items_served', { ascending: false })
      .limit(10),
    canDecide
      ? supabase
          .from('v_approval_queue')
          .select('*')
          .order('requested_at', { ascending: false })
          .limit(50)
      : Promise.resolve({ data: [] as ApprovalRow[] }),
  ]);

  const byMethod = Object.fromEntries((collections ?? []).map((c) => [c.method, Number(c.collected_paise)]));

  return (
    <div className="space-y-6">
      <h1 className="text-lg font-semibold text-ink-900">Today</h1>

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Stat label="Sales" value={<Money paise={Number(sales?.total_paise ?? 0)} />} hint={`${sales?.invoices ?? 0} bills`} />
        <Stat label="UPI collected" value={<Money paise={byMethod.upi ?? 0} />} />
        <Stat label="Cash collected" value={<Money paise={byMethod.cash ?? 0} />} />
        <Stat
          label="Average bill"
          value={<Money paise={Number(sales?.average_order_paise ?? 0)} />}
          hint={sales?.outstanding_paise ? `${'₹'}${(Number(sales.outstanding_paise) / 100).toFixed(0)} unpaid` : undefined}
        />
      </div>

      {canDecide && identity && (
        <Approvals branchId={identity.branchId ?? ''} initialRows={(approvals ?? []) as ApprovalRow[]} />
      )}

      <div className="grid gap-6 lg:grid-cols-2">
        <Card title="Best selling">
          {!topItems?.length ? (
            <EmptyState title="No sales recorded yet" />
          ) : (
            <ul className="divide-y divide-ink-100">
              {topItems.map((i) => (
                <li key={i.item_name} className="flex items-center gap-3 py-2">
                  <span className="truncate text-sm text-ink-800">{i.item_name}</span>
                  <span className="ml-auto text-xs tabular text-ink-500">{i.units_sold} sold</span>
                  <Money paise={Number(i.revenue_paise)} className="w-24 text-right text-sm font-medium" />
                </li>
              ))}
            </ul>
          )}
        </Card>

        <Card title="Staff">
          {!staff?.length ? (
            <EmptyState title="No staff yet" />
          ) : (
            <ul className="divide-y divide-ink-100">
              {staff.map((s) => (
                <li key={s.full_name} className="flex items-center gap-3 py-2">
                  <span className={`size-2 rounded-full ${s.is_on_duty ? 'bg-emerald-500' : 'bg-ink-300'}`} aria-hidden />
                  <span className="truncate text-sm text-ink-800">{s.full_name}</span>
                  <span className="text-xs capitalize text-ink-500">{s.role}</span>
                  <span className="ml-auto text-xs tabular text-ink-500">
                    {s.items_served} served · {s.requests_handled} requests
                  </span>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>

      <p className="mt-4 text-sm text-ink-600">
        These are today&apos;s figures. For any other period, and for dishes,
        categories, peak hours, staff and tables, see{' '}
        <Link href="/reports" className="underline">Reports</Link>.
      </p>
    </div>
  );
}
