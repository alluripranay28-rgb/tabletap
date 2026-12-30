import type { SupabaseClient } from '@supabase/supabase-js';
import { dailyTotals } from './desk-data';
import type { CashierBranch, CashierTotals, DailyCollectionRow, DailySalesRow, FloorRow } from './types';

/** Read under the caller's JWT and existing RLS; no payment mutations or new channels. */
export async function readDesk(client: SupabaseClient, branchId: string) {
  const now = new Date();
  // UTC yesterday covers all IANA time zones; only the branch's local date is counted.
  const since = new Date(now.getTime() - 86400000).toISOString().slice(0, 10);
  let floor = client.from('v_floor_plan').select('table_id,branch_id,label,zone,state,ordering_disabled,session_id,running_total_paise,items_total,items_outstanding').order('label');
  let branches = client.from('branches').select('id,name,timezone').eq('is_active', true);
  let sales = client.from('v_daily_sales').select('branch_id,business_date,paid_invoices').gte('business_date', since);
  let collections = client.from('v_daily_collections').select('branch_id,business_date,collected_paise').gte('business_date', since);
  if (branchId) {
    floor = floor.eq('branch_id', branchId);
    branches = branches.eq('id', branchId);
    sales = sales.eq('branch_id', branchId);
    collections = collections.eq('branch_id', branchId);
  }
  const [f,b,s,c] = await Promise.all([floor,branches,sales,collections]);
  const branchRows = (b.data ?? []) as CashierBranch[];
  let totals: CashierTotals | null = null;
  let totalsError = Boolean(b.error || s.error || c.error || !branchRows.length);
  if (!totalsError) {
    try { totals = dailyTotals(now, branchRows, (s.data ?? []) as DailySalesRow[], (c.data ?? []) as DailyCollectionRow[]); }
    catch { totalsError = true; }
  }
  return {
    floor: f.error ? null : (f.data ?? []) as FloorRow[],
    branches: b.error ? null : branchRows,
    totals,
    floorError: f.error ? 'Live floor unavailable. Billing queues remain accessible.' : null,
    totalsError,
  };
}
