'use client';

import { useEffect, useMemo, useState } from 'react';
import { createClient } from '@/lib/supabase/client';
import { Card, EmptyState, Money, Pill, Stat } from '@/components/ui';
import { downloadCsv, rupees } from '@/lib/csv';

type DailyRow = {
  business_date: string; invoices: number; paid_invoices: number;
  gross_paise: number; discounts_paise: number; complimentary_paise: number;
  tax_paise: number; service_charge_paise: number; total_paise: number;
  collected_paise: number; refunded_paise: number; outstanding_paise: number;
};
type CollectionRow = { business_date: string; method: string; payment_count: number; collected_paise: number };
type ItemRow = {
  item_id: string; item_name: string; category_name: string | null;
  times_ordered: number; units_sold: number; revenue_paise: number;
  complimentary_count: number; cancelled_count: number; avg_prep_minutes: number | null;
};
type CategoryRow = { category_id: string | null; category_name: string; units_sold: number; revenue_paise: number; share_bp: number };
type BusyRow = { day_of_week: number; hour_of_day: number; orders: number; covers: number; revenue_paise: number };
type StaffRow = {
  staff_id: string; full_name: string; role: string; items_served: number;
  tables_served: number; revenue_served_paise: number; requests_handled: number;
  avg_response_seconds: number | null;
};
type TableRow = {
  table_id: string; table_label: string; zone: string | null; seats: number;
  sessions: number; covers: number; items_revenue_paise: number;
  avg_occupancy_minutes: number | null; revenue_per_seat_paise: number;
};

const field =
  'rounded-lg border border-ink-300 surface px-3 py-2 text-sm text-ink-900 outline-none focus:border-ink-500';
const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

/** Local date as YYYY-MM-DD. `toISOString()` is UTC, which in India is the
 *  previous day for the first five and a half hours of every morning — long
 *  enough for somebody opening the reports before dawn to be shown
 *  yesterday and told it is today. */
function ymd(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function daysAgo(n: number): string {
  const d = new Date();
  d.setDate(d.getDate() - n);
  return ymd(d);
}

const PRESETS: { label: string; from: () => string; to: () => string }[] = [
  { label: 'Today', from: () => daysAgo(0), to: () => daysAgo(0) },
  { label: 'Last 7 days', from: () => daysAgo(6), to: () => daysAgo(0) },
  { label: 'Last 30 days', from: () => daysAgo(29), to: () => daysAgo(0) },
  {
    label: 'This month',
    from: () => { const d = new Date(); return ymd(new Date(d.getFullYear(), d.getMonth(), 1)); },
    to: () => daysAgo(0),
  },
  {
    label: 'Last month',
    from: () => { const d = new Date(); return ymd(new Date(d.getFullYear(), d.getMonth() - 1, 1)); },
    to: () => { const d = new Date(); return ymd(new Date(d.getFullYear(), d.getMonth(), 0)); },
  },
];

/**
 * Business reports (module 66).
 *
 * Six questions an owner actually asks, and nothing else: what did I take,
 * what sells, when am I busy, who is serving, which tables earn, and how do
 * people pay. Each section exports to CSV, because the next thing an owner
 * does with a number is send it to their accountant.
 *
 * Every figure is read for a date range. v_daily_sales and
 * v_daily_collections already carry a business_date so they are filtered
 * here; the other four come from the 0070 functions, which are plain stable
 * SQL and so run under the caller's own row-level security.
 *
 * Totals are summed in the browser from day rows rather than asked for
 * separately. One source for both the chart and the tile means they cannot
 * disagree — and a tile that disagrees with the chart above it is worse than
 * no tile, because it makes the reader distrust both.
 */
export function ReportsScreen({
  branches, branchId, canSeeFinancial,
}: {
  branches: { id: string; name: string; timezone: string }[];
  branchId: string | null;
  canSeeFinancial: boolean;
}) {
  const [supabase] = useState(createClient);
  const [from, setFrom] = useState(daysAgo(29));
  const [to, setTo] = useState(daysAgo(0));
  const [branch, setBranch] = useState(branchId ?? '');
  const [error, setError] = useState<string | null>(null);

  /**
   * Loading is DERIVED, not a flag the effect sets.
   *
   * Setting one at the top of the fetch is a setState in the body of an
   * effect, which React's lint rule rejects and which asks the component to
   * render once and then correct itself. Recording which period the data on
   * screen belongs to answers the same question by comparison, and answers
   * a second one for free: whether what is drawn matches the controls.
   */
  const [loadedFor, setLoadedFor] = useState<string | null>(null);
  const periodKey = `${from}|${to}|${branch}`;
  const busyLoading = loadedFor !== periodKey;

  const [daily, setDaily] = useState<DailyRow[]>([]);
  const [collections, setCollections] = useState<CollectionRow[]>([]);
  const [items, setItems] = useState<ItemRow[]>([]);
  const [categories, setCategories] = useState<CategoryRow[]>([]);
  const [busy, setBusy] = useState<BusyRow[]>([]);
  const [staff, setStaff] = useState<StaffRow[]>([]);
  const [tables, setTables] = useState<TableRow[]>([]);

  useEffect(() => {
    // A range changed twice in a second starts two fetches, and nothing
    // guarantees they come back in order. Without this, the slower first
    // response lands last and the screen shows figures for a period the
    // controls no longer say.
    let cancelled = false;

    void (async () => {
    const args = { p_from: from, p_to: to, p_branch: branch || null };
    const dashboard = await supabase.rpc('report_dashboard_phase7', args);
    if (cancelled) return;
    if (!dashboard.error && dashboard.data && typeof dashboard.data === 'object') {
      const d = dashboard.data as {
        daily: DailyRow[]; collections: CollectionRow[]; items: ItemRow[];
        categories: CategoryRow[]; busy: BusyRow[]; staff: StaffRow[]; tables: TableRow[];
      };
      setError(null);
      setDaily(d.daily ?? []);
      setCollections(d.collections ?? []);
      setItems(d.items ?? []);
      setCategories(d.categories ?? []);
      setBusy(d.busy ?? []);
      setStaff(d.staff ?? []);
      setTables(d.tables ?? []);
      setLoadedFor(periodKey);
      return;
    }
    // A rollback or a partial migration must not strand an already-open report.
    // Preserve the former per-panel results and error reporting on failure.

    let sales = supabase.from('v_daily_sales').select('*')
      .gte('business_date', from).lte('business_date', to).order('business_date');
    let coll = supabase.from('v_daily_collections').select('*')
      .gte('business_date', from).lte('business_date', to);
    if (branch) { sales = sales.eq('branch_id', branch); coll = coll.eq('branch_id', branch); }

    const [s, c, i, cat, b, st, t] = await Promise.all([
      sales, coll,
      supabase.rpc('report_items', args),
      supabase.rpc('report_categories', args),
      supabase.rpc('report_busy', args),
      supabase.rpc('report_staff', args),
      supabase.rpc('report_tables', args),
    ]);
    if (cancelled) return;

    const failure = [s, c, i, cat, b, st, t].find((r) => r.error);
    setError(failure?.error ? failure.error.message : null);

    setDaily((s.data ?? []) as DailyRow[]);
    setCollections((c.data ?? []) as CollectionRow[]);
    setItems((i.data ?? []) as ItemRow[]);
    setCategories((cat.data ?? []) as CategoryRow[]);
    setBusy((b.data ?? []) as BusyRow[]);
    setStaff((st.data ?? []) as StaffRow[]);
    setTables((t.data ?? []) as TableRow[]);
    setLoadedFor(periodKey);
    })();

    return () => { cancelled = true; };
  }, [supabase, from, to, branch, periodKey]);

  // Derived, not stored: see the note above about the tile and the chart.
  const totals = useMemo(() => {
    const sum = (k: keyof DailyRow) => daily.reduce((n, d) => n + Number(d[k] ?? 0), 0);
    const covers = tables.reduce((n, t) => n + Number(t.covers), 0);
    const bills = sum('paid_invoices');
    return {
      gross: sum('gross_paise'),
      total: sum('total_paise'),
      collected: sum('collected_paise'),
      outstanding: sum('outstanding_paise'),
      discounts: sum('discounts_paise'),
      complimentary: sum('complimentary_paise'),
      tax: sum('tax_paise'),
      refunded: sum('refunded_paise'),
      bills,
      covers,
      // The two figures every restaurant watches. Guarded, because a range
      // with no trade would otherwise show NaN where a zero belongs.
      perBill: bills > 0 ? Math.round(sum('total_paise') / bills) : 0,
      perCover: covers > 0 ? Math.round(sum('total_paise') / covers) : 0,
    };
  }, [daily, tables]);

  const byMethod = useMemo(() => {
    const m = new Map<string, { count: number; paise: number }>();
    for (const c of collections) {
      const cur = m.get(c.method) ?? { count: 0, paise: 0 };
      m.set(c.method, {
        count: cur.count + Number(c.payment_count),
        paise: cur.paise + Number(c.collected_paise),
      });
    }
    return [...m.entries()].sort((a, b) => b[1].paise - a[1].paise);
  }, [collections]);

  const nothing = !busyLoading && daily.length === 0 && items.length === 0;

  /**
   * Money ordered but not yet billed.
   *
   * "Billed ₹0" sitting above "What sells ₹740" is the kind of pair that
   * makes a reader stop trusting both numbers, even though each is right:
   * the first counts invoices, the second counts what left the kitchen, and
   * a table still eating has the one without the other. Saying so is the
   * difference between a report that looks broken and one that explains
   * itself.
   */
  const orderedNotBilled = useMemo(() => {
    const ordered = items.reduce((n, i) => n + Number(i.revenue_paise), 0);
    return ordered > 0 && totals.total === 0 ? ordered : 0;
  }, [items, totals.total]);

  return (
    <div className="space-y-4">
      <h1 className="text-[22px] font-bold text-ink-900">Reports</h1>

      <Card title="Period">
        <div className="flex flex-wrap items-end gap-2">
          {PRESETS.map((p) => {
            const active = from === p.from() && to === p.to();
            return (
              <button
                key={p.label}
                type="button"
                className={`rounded-lg border px-3 py-1.5 text-sm ${
                  active ? 'border-ink-900 bg-ink-900 text-ink-50' : 'border-ink-300'
                }`}
                onClick={() => { setFrom(p.from()); setTo(p.to()); }}
              >
                {p.label}
              </button>
            );
          })}
          <label className="flex flex-col gap-1 text-sm">
            <span className="text-ink-600">From</span>
            <input type="date" className={field} value={from} max={to}
              onChange={(e) => setFrom(e.target.value)} />
          </label>
          <label className="flex flex-col gap-1 text-sm">
            <span className="text-ink-600">To</span>
            <input type="date" className={field} value={to} min={from}
              onChange={(e) => setTo(e.target.value)} />
          </label>
          {branches.length > 1 && (
            <label className="flex flex-col gap-1 text-sm">
              <span className="text-ink-600">Branch</span>
              <select className={field} value={branch} onChange={(e) => setBranch(e.target.value)}>
                <option value="">All branches</option>
                {branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
              </select>
            </label>
          )}
        </div>
        {error && <p className="mt-3 rounded-lg bg-err-tint px-3 py-2 text-sm text-err">{error}</p>}
      </Card>

      {busyLoading ? (
        <Card title="Loading"><div className="h-24 animate-pulse rounded-lg bg-ink-100" /></Card>
      ) : nothing ? (
        <Card title="Nothing to report">
          <EmptyState
            title="No trade in these dates"
            body="Pick a wider period, or a different branch."
          />
        </Card>
      ) : (
        <>
          <Card title="The money">
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              <Stat label="Billed" value={<Money paise={totals.total} />}
                hint={`${totals.bills} settled bill${totals.bills === 1 ? '' : 's'}`} />
              <Stat label="Collected" value={<Money paise={totals.collected} />}
                hint={totals.outstanding > 0 ? `${rupees(totals.outstanding)} still outstanding` : 'nothing outstanding'} />
              <Stat label="Average bill" value={<Money paise={totals.perBill} />} />
              <Stat label="Per guest" value={<Money paise={totals.perCover} />}
                hint={`${totals.covers} guest${totals.covers === 1 ? '' : 's'}`} />
            </div>
            {canSeeFinancial && (
              <div className="mt-4 grid grid-cols-2 gap-3 border-t border-ink-200 pt-4 sm:grid-cols-4">
                <Stat label="Gross" value={<Money paise={totals.gross} />} />
                <Stat label="Discounts" value={<Money paise={totals.discounts} />} />
                <Stat label="Given away" value={<Money paise={totals.complimentary} />} />
                <Stat label="Tax" value={<Money paise={totals.tax} />}
                  hint={totals.refunded > 0 ? `${rupees(totals.refunded)} refunded` : undefined} />
              </div>
            )}
            {orderedNotBilled > 0 && (
              <p className="mt-3 rounded-lg bg-warn-tint px-3 py-2 text-sm text-warn">
                <Money paise={orderedNotBilled} /> has been ordered in this period but
                no bill has been issued yet — tables still eating are not counted
                in the figures above.
              </p>
            )}
            <DayChart rows={daily} />
            <ExportButton
              name={`sales-${from}-to-${to}.csv`}
              header={['Date', 'Bills', 'Settled', 'Gross', 'Discounts', 'Complimentary',
                'Tax', 'Service charge', 'Total', 'Collected', 'Refunded', 'Outstanding']}
              rows={daily.map((d) => [
                d.business_date, d.invoices, d.paid_invoices, canSeeFinancial ? rupees(d.gross_paise) : '',
                canSeeFinancial ? rupees(d.discounts_paise) : '', canSeeFinancial ? rupees(d.complimentary_paise) : '', canSeeFinancial ? rupees(d.tax_paise) : '',
                rupees(d.service_charge_paise), rupees(d.total_paise),
                rupees(d.collected_paise), canSeeFinancial ? rupees(d.refunded_paise) : '', rupees(d.outstanding_paise),
              ])}
            />
          </Card>

          <Card title="How guests paid">
            {byMethod.length === 0 ? (
              <EmptyState title="Nothing collected in these dates" />
            ) : (
              <ul className="space-y-2">
                {byMethod.map(([method, v]) => {
                  const share = totals.collected > 0 ? (v.paise / totals.collected) * 100 : 0;
                  return (
                    <li key={method}>
                      <div className="flex items-baseline justify-between text-sm">
                        <span className="font-medium capitalize text-ink-800">{method}</span>
                        <span className="text-ink-600">
                          <Money paise={v.paise} /> · {v.count} payment{v.count === 1 ? '' : 's'}
                        </span>
                      </div>
                      <div className="mt-1 h-2 rounded-full bg-ink-100">
                        <div className="h-2 rounded-full bg-ink-900" style={{ width: `${share}%` }} />
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </Card>

          <Card title="What sells">
            {items.length === 0 ? <EmptyState title="Nothing was ordered in these dates" /> : (
              <>
                <table className="w-full text-sm">
                  <thead className="text-left text-xs uppercase tracking-wide text-ink-500">
                    <tr>
                      <th className="pb-2">Dish</th>
                      <th className="pb-2 text-right">Sold</th>
                      <th className="pb-2 text-right">Revenue</th>
                      <th className="hidden pb-2 text-right sm:table-cell">Free</th>
                      <th className="hidden pb-2 text-right sm:table-cell">Cancelled</th>
                      <th className="hidden pb-2 text-right sm:table-cell">Avg prep</th>
                    </tr>
                  </thead>
                  <tbody>
                    {items.slice(0, 25).map((i) => (
                      <tr key={i.item_id} className="border-t border-ink-100">
                        <td className="py-1.5">
                          {i.item_name}
                          {i.category_name && (
                            <span className="ml-2 text-xs text-ink-500">{i.category_name}</span>
                          )}
                        </td>
                        <td className="py-1.5 text-right tabular-nums">{i.units_sold}</td>
                        <td className="py-1.5 text-right tabular-nums"><Money paise={i.revenue_paise} /></td>
                        <td className="hidden py-1.5 text-right tabular-nums sm:table-cell">
                          {i.complimentary_count || '—'}
                        </td>
                        <td className="hidden py-1.5 text-right tabular-nums sm:table-cell">
                          {i.cancelled_count > 0
                            ? <Pill tone="warn">{i.cancelled_count}</Pill>
                            : '—'}
                        </td>
                        <td className="hidden py-1.5 text-right tabular-nums sm:table-cell">
                          {i.avg_prep_minutes !== null ? `${i.avg_prep_minutes} min` : '—'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {items.length > 25 && (
                  <p className="mt-2 text-xs text-ink-500">
                    Showing the top 25 of {items.length}. The export has them all.
                  </p>
                )}
                <ExportButton
                  name={`dishes-${from}-to-${to}.csv`}
                  header={['Dish', 'Category', 'Times ordered', 'Units sold', 'Revenue',
                    'Complimentary', 'Cancelled', 'Average prep minutes']}
                  rows={items.map((i) => [
                    i.item_name, i.category_name ?? '', i.times_ordered, i.units_sold,
                    rupees(i.revenue_paise), i.complimentary_count, i.cancelled_count,
                    i.avg_prep_minutes ?? '',
                  ])}
                />
              </>
            )}
          </Card>

          {categories.length > 0 && (
            <Card title="By category">
              <ul className="space-y-2">
                {categories.map((c) => (
                  <li key={c.category_id ?? c.category_name}>
                    <div className="flex items-baseline justify-between text-sm">
                      <span className="font-medium text-ink-800">{c.category_name}</span>
                      <span className="text-ink-600">
                        <Money paise={c.revenue_paise} /> · {(c.share_bp / 100).toFixed(1)}%
                      </span>
                    </div>
                    <div className="mt-1 h-2 rounded-full bg-ink-100">
                      <div className="h-2 rounded-full bg-ink-900"
                        style={{ width: `${c.share_bp / 100}%` }} />
                    </div>
                  </li>
                ))}
              </ul>
            </Card>
          )}

          <Card title="When you are busy">
            <BusyGrid rows={busy} />
          </Card>

          {staff.length > 0 && (
            <Card title="Who served">
              <table className="w-full text-sm">
                <thead className="text-left text-xs uppercase tracking-wide text-ink-500">
                  <tr>
                    <th className="pb-2">Name</th>
                    <th className="pb-2 text-right">Items</th>
                    <th className="pb-2 text-right">Tables</th>
                    <th className="hidden pb-2 text-right sm:table-cell">Requests</th>
                    <th className="hidden pb-2 text-right sm:table-cell">Answered in</th>
                  </tr>
                </thead>
                <tbody>
                  {staff.map((s) => (
                    <tr key={s.staff_id} className="border-t border-ink-100">
                      <td className="py-1.5">
                        {s.full_name}
                        <span className="ml-2 text-xs capitalize text-ink-500">{s.role}</span>
                      </td>
                      <td className="py-1.5 text-right tabular-nums">{s.items_served}</td>
                      <td className="py-1.5 text-right tabular-nums">{s.tables_served}</td>
                      <td className="hidden py-1.5 text-right tabular-nums sm:table-cell">
                        {s.requests_handled || '—'}
                      </td>
                      <td className="hidden py-1.5 text-right tabular-nums sm:table-cell">
                        {s.avg_response_seconds !== null
                          ? `${Math.round(s.avg_response_seconds)}s` : '—'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <ExportButton
                name={`staff-${from}-to-${to}.csv`}
                header={['Name', 'Role', 'Items served', 'Tables served', 'Value served',
                  'Requests handled', 'Average response seconds']}
                rows={staff.map((s) => [
                  s.full_name, s.role, s.items_served, s.tables_served,
                  rupees(s.revenue_served_paise), s.requests_handled, s.avg_response_seconds ?? '',
                ])}
              />
            </Card>
          )}

          {tables.length > 0 && (
            <Card title="Which tables earn">
              <p className="mb-3 text-xs text-ink-500">
                Revenue here is what was ordered at the table, before the
                bill&apos;s tax and discounts — so a merged bill still credits
                each table with its own share.
              </p>
              <table className="w-full text-sm">
                <thead className="text-left text-xs uppercase tracking-wide text-ink-500">
                  <tr>
                    <th className="pb-2">Table</th>
                    <th className="pb-2 text-right">Sittings</th>
                    <th className="pb-2 text-right">Guests</th>
                    <th className="pb-2 text-right">Ordered</th>
                    <th className="hidden pb-2 text-right sm:table-cell">Per seat</th>
                    <th className="hidden pb-2 text-right sm:table-cell">Avg stay</th>
                  </tr>
                </thead>
                <tbody>
                  {tables.map((t) => (
                    <tr key={t.table_id} className="border-t border-ink-100">
                      <td className="py-1.5">
                        {t.table_label}
                        {t.zone && <span className="ml-2 text-xs text-ink-500">{t.zone}</span>}
                      </td>
                      <td className="py-1.5 text-right tabular-nums">{t.sessions}</td>
                      <td className="py-1.5 text-right tabular-nums">{t.covers}</td>
                      <td className="py-1.5 text-right tabular-nums">
                        <Money paise={t.items_revenue_paise} />
                      </td>
                      <td className="hidden py-1.5 text-right tabular-nums sm:table-cell">
                        <Money paise={t.revenue_per_seat_paise} />
                      </td>
                      <td className="hidden py-1.5 text-right tabular-nums sm:table-cell">
                        {t.avg_occupancy_minutes !== null ? `${t.avg_occupancy_minutes} min` : '—'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <ExportButton
                name={`tables-${from}-to-${to}.csv`}
                header={['Table', 'Zone', 'Seats', 'Sittings', 'Guests', 'Ordered',
                  'Per seat', 'Average stay minutes']}
                rows={tables.map((t) => [
                  t.table_label, t.zone ?? '', t.seats, t.sessions, t.covers,
                  rupees(t.items_revenue_paise), rupees(t.revenue_per_seat_paise),
                  t.avg_occupancy_minutes ?? '',
                ])}
              />
            </Card>
          )}
        </>
      )}
    </div>
  );
}

function ExportButton({ name, header, rows }: {
  name: string; header: string[]; rows: unknown[][];
}) {
  return (
    <button
      type="button"
      className="mt-3 rounded-lg border border-ink-300 px-3 py-1.5 text-sm"
      onClick={() => downloadCsv(name, header, rows)}
    >
      Export CSV
    </button>
  );
}

/** Takings day by day. Bars rather than a line, because the gaps matter:
 *  a closed Monday should read as nothing, not as a line sloping through it. */
function DayChart({ rows }: { rows: DailyRow[] }) {
  if (rows.length < 2) return null;
  const max = Math.max(...rows.map((r) => Number(r.total_paise)), 1);
  return (
    <div className="mt-4">
      <div className="flex h-28 items-end gap-0.5">
        {rows.map((r) => {
          const h = (Number(r.total_paise) / max) * 100;
          return (
            <div
              key={r.business_date}
              className="flex-1 rounded-t bg-ink-900/80 hover:bg-ink-900"
              style={{ height: `${Math.max(h, 1)}%` }}
              title={`${r.business_date} · ₹${rupees(r.total_paise)} · ${r.paid_invoices} bills`}
            />
          );
        })}
      </div>
      <div className="mt-1 flex justify-between text-xs text-ink-500">
        <span>{rows[0]!.business_date}</span>
        <span>{rows[rows.length - 1]!.business_date}</span>
      </div>
    </div>
  );
}

/**
 * Weekday against hour of day.
 *
 * Only the hours that ever saw an order are drawn — a restaurant that opens
 * at eleven should not read twelve columns of nothing before it does. The
 * shade is relative to the busiest hour in the period, so the grid answers
 * "when, compared with my own week", not "compared with some other
 * restaurant".
 */
function BusyGrid({ rows }: { rows: BusyRow[] }) {
  if (rows.length === 0) return <EmptyState title="No orders in these dates" />;
  const hours = [...new Set(rows.map((r) => r.hour_of_day))].sort((a, b) => a - b);
  const max = Math.max(...rows.map((r) => Number(r.orders)), 1);
  const at = new Map(rows.map((r) => [`${r.day_of_week}-${r.hour_of_day}`, r]));
  return (
    <div className="overflow-x-auto">
      <table className="text-xs">
        <thead>
          <tr>
            <th className="pr-2" />
            {hours.map((h) => (
              <th key={h} className="px-0.5 pb-1 font-normal text-ink-500">
                {String(h).padStart(2, '0')}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {DAYS.map((label, n) => (
            <tr key={label}>
              <th className="pr-2 text-right font-normal text-ink-500">{label}</th>
              {hours.map((h) => {
                const cell = at.get(`${n + 1}-${h}`);
                const v = cell ? Number(cell.orders) / max : 0;
                return (
                  <td key={h} className="p-0.5">
                    <div
                      className="h-6 w-6 rounded"
                      // A single hue darkening with volume. A rainbow scale
                      // would imply categories where there is only "more".
                      style={{ backgroundColor: v === 0 ? 'rgb(244 244 245)' : `rgba(24, 34, 31, ${0.15 + v * 0.85})` }}
                      title={cell
                        ? `${label} ${String(h).padStart(2, '0')}:00 — ${cell.orders} orders, ₹${rupees(cell.revenue_paise)}`
                        : `${label} ${String(h).padStart(2, '0')}:00 — nothing`}
                    />
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
      <p className="mt-2 text-xs text-ink-500">Darker is busier. Hover for the figures.</p>
    </div>
  );
}
