import Link from 'next/link';
import { redirect } from 'next/navigation';
import { aggregateDailySales } from './dashboard-data';
import { createClient } from '@/lib/supabase/server';
import { can, getStaffIdentity } from '@/lib/auth';
import { Card, EmptyState, Money, Stat } from '@/components/ui';
import { Cols, HBars } from '@/components/charts';
import { Approvals, type ApprovalRow } from './approvals';
import { OwnerLive } from './owner-live';

export const dynamic = 'force-dynamic';

/** Owner dashboard (modules 37, 47, 66). */
export default async function OwnerPage() {
  const identity = await getStaffIdentity();
  if (!identity) redirect('/login');
  if (identity.role !== 'owner') redirect('/');
  const supabase = await createClient();

  // One clock reading for the whole render. Date.now() called inside the
  // helper would be a fresh reading per call, which the lint rule on
  // impure functions in render catches and which would, at a midnight
  // boundary, let the seven columns disagree with the stats above them.
  const now = new Date();
  const today = now.toISOString().slice(0, 10);
  const dayBefore = (n: number) =>
    new Date(now.getTime() - n * 86_400_000).toISOString().slice(0, 10);
  const weekStart = dayBefore(6);
  const monthStart = dayBefore(29);

  // The approval queue is the owner's alone — 0028 scopes the read to the
  // asker and to whoever holds approval.decide — so it is fetched only for
  // someone who can act on it rather than shown empty to everyone else.
  const canDecide = identity ? can(identity, 'approval.decide') : false;

  const [
    { data: week },
    { data: collections },
    { data: items },
    { data: staff },
    { data: floor },
    { count: pendingItems },
    { data: bills },
    { count: reviewTaps },
    { data: approvals },
    { data: branches },
  ] = await Promise.all([
    // Seven rows, not one: the same view answers today's figures and the
    // week's chart, so this is one round trip rather than two.
    supabase
      .from('v_daily_sales')
      .select('business_date, paid_invoices, total_paise, collected_paise, average_order_paise')
      .gte('business_date', weekStart)
      .order('business_date'),
    supabase
      .from('v_daily_collections')
      .select('method, collected_paise')
      .gte('business_date', monthStart),
    supabase
      .from('v_item_performance')
      .select('item_name, units_sold, revenue_paise, avg_prep_minutes')
      .order('revenue_paise', { ascending: false })
      .limit(60),
    supabase
      .from('v_staff_performance')
      .select('full_name, role, is_on_duty, items_served, requests_handled')
      .order('items_served', { ascending: false })
      .limit(10),
    supabase.from('v_floor_plan').select('state, session_id'),
    supabase.from('v_kitchen_queue').select('order_item_id', { count: 'exact', head: true }),
    supabase.from('v_recent_bills').select('status'),
    supabase
      .from('review_link_clicks')
      .select('id', { count: 'exact', head: true })
      .gte('clicked_at', `${monthStart}T00:00:00Z`),
    canDecide
      ? supabase
          .from('v_approval_queue')
          .select('*')
          .order('requested_at', { ascending: false })
          .limit(50)
      : Promise.resolve({ data: [] as ApprovalRow[] }),
    supabase.from('branches').select('id, name').eq('is_active', true).order('name'),
  ]);

  const days = aggregateDailySales(week ?? []);
  const todayRow = days.find((d) => d.business_date === today);

  const byMethod = new Map<string, number>();
  for (const c of collections ?? []) {
    byMethod.set(c.method, (byMethod.get(c.method) ?? 0) + Number(c.collected_paise));
  }

  const occupied = (floor ?? []).filter((t) => t.session_id).length;
  const available = (floor ?? []).filter((t) => t.state === 'available' && !t.session_id).length;
  const unpaid = (bills ?? []).filter((b) =>
    ['issued', 'partially_paid', 'reopened'].includes(b.status),
  ).length;

  // Weighted by how often each dish was actually sold. A plain mean over
  // dishes would let one slow dish ordered twice outweigh a fast one sold
  // two hundred times, which is not what "average preparation" means to
  // the person reading it.
  let prepUnits = 0;
  let prepMinutes = 0;
  for (const i of items ?? []) {
    if (i.avg_prep_minutes == null) continue;
    prepUnits += Number(i.units_sold);
    prepMinutes += Number(i.avg_prep_minutes) * Number(i.units_sold);
  }
  // The reference rounds to whole minutes. Kept — except that a kitchen
  // whose average rounds to zero is a kitchen that is fast, not one with
  // no data, and "0 min" reads like the latter.
  const avgPrep = prepUnits > 0 ? Math.round(prepMinutes / prepUnits) : null;
  const avgPrepLabel =
    avgPrep === null ? '—' : avgPrep === 0 ? 'under a minute' : `${avgPrep} min`;

  const salesChart = (
    <Card title="Sales, last 7 days">
          <Cols
            rows={Array.from({ length: 7 }, (_, n) => {
              const date = dayBefore(6 - n);
              const row = days.find((d) => d.business_date === date);
              return [date.slice(8), Number(row?.total_paise ?? 0)] as [string, number];
            })}
          />
        </Card>
  );

  return (
    <div className="staff-dashboard space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div><h1 className="text-[29px] font-bold tracking-tight text-ink-900">Business overview</h1>
          <p className="text-sm text-ink-600">{identity?.restaurantName || 'TableTap'} · Today&apos;s restaurant performance</p></div>
        <div className="flex flex-wrap gap-2">
          {can(identity, 'ops.manage_shift') && <Link href="/closing" className="owner-action">Close day</Link>}
          {can(identity, 'order.update_kitchen') && <Link href="/kitchen" className="owner-action owner-action-primary">View live orders</Link>}
        </div>
      </div>

      <div className="staff-stats owner-kpis">
        <Stat label="Collected today" value={<Money paise={Number(todayRow?.collected_paise ?? 0)} />} />
        <Stat label="Paid orders today" value={todayRow?.paid_invoices ?? 0} />
        <Stat label="Occupied tables" value={occupied} />
        <Stat label="Pending payments" value={unpaid} />
      </div>

      {identity?.role === 'owner' && <OwnerLive branches={branches ?? []} initialBranchId={identity.branchId} salesChart={salesChart} />}

      {identity?.role === 'owner' && <Card title="Quick actions">
        <div className="owner-quick-links">
          {([
            ['/manager', 'Live floor'], ['/manager/layout', 'Tables & QR'], ['/settings', 'QR design & review settings'],
            ['/menu', 'Manage menu'], ['/staff', 'Manage staff'], ['/cashier', 'Billing & POS'],
            ['/inventory', 'Inventory & expenses'], ['/reports', 'Analytics'], ['/diary', 'Reservations'],
            ['/closing', 'Day closing'], ['/attendance', 'Attendance'], ['/offers', 'Offers'],
          ] as const).map(([href,label]) => <Link key={href} href={href} className="owner-action">{label}</Link>)}
        </div>
      </Card>}

      <div className="staff-stats owner-kpis">
        <Stat label="Average order value" value={<Money paise={Number(todayRow?.average_order_paise ?? 0)} />} />
        <Stat label="Available tables" value={available} />
        <Stat label="Pending orders" value={pendingItems ?? 0} />
        <Stat label="Google review taps" value={reviewTaps ?? 0} hint="last 30 days" />
        <Stat label="Average preparation" value={avgPrepLabel} hint={avgPrep === null ? 'nothing timed yet' : undefined} />
      </div>

      {canDecide && identity && (
        <div id="approvals"><Approvals branchId={identity.branchId ?? ''} initialRows={(approvals ?? []) as ApprovalRow[]} /></div>
      )}

      {/* .grid — auto-fill from min(100%,260px), 12px gap. */}
      <div className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,260px),1fr))] gap-3">
        <Card title="Top-selling items, 30 days">
          <HBars
            rows={(items ?? []).map((i) => [i.item_name, Number(i.units_sold)])}
            format={(v) => `${v} sold`}
            limit={6}
            empty="No sales recorded yet."
          />
        </Card>

        <Card title="Payment methods, 30 days">
          <HBars rows={[...byMethod.entries()]} empty="Nothing collected yet." />
        </Card>

        
      </div>

      <Card title="Staff" action={can(identity, 'staff.manage') ? (
        <Link href="/staff#staff-directory" className="rounded-md border border-ink-300 px-3 py-1.5 text-sm font-medium hover:bg-ink-50">
          Manage staff / reset password
        </Link>
      ) : undefined}>
        {!staff?.length ? (
          <EmptyState title="No staff yet" />
        ) : (
          <ul className="divide-y divide-ink-100">
            {staff.map((s) => (
              <li key={s.full_name} className="staff-team-row flex items-center gap-3 py-2">
                <span className={`size-2 rounded-full ${s.is_on_duty ? 'bg-ok' : 'bg-ink-300'}`} aria-hidden />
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

      <p className="mt-4 text-sm text-ink-600">
        Today&apos;s figures come from bills issued today. For any other period, and
        for categories, peak hours and tables, see{' '}
        <Link href="/reports" className="underline">Reports</Link>.
      </p>
    </div>
  );
}

