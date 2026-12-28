import { redirect } from 'next/navigation';
import { createClient } from '@/lib/supabase/server';
import { can, getStaffIdentity } from '@/lib/auth';
import { Worklist, type FloorTable, type Task } from './worklist';

export const dynamic = 'force-dynamic';

/**
 * Waiter dashboard (requirements 10, 13, 16).
 *
 * `v_waiter_worklist` unions the four things a waiter is on the hook for —
 * food to collect, service requests, cash to collect, tables to clear.
 *
 * Both queries fetch the whole branch rather than filtering to this person.
 * RLS scopes rows to the restaurant and branch, not to an individual waiter,
 * so a `waiter_id` filter here would be the application's own idea of
 * relevance — and it would hide unassigned work from everyone. The split
 * between "waiting on you" and the whole floor is made in the component,
 * where the waiter can see both and choose.
 */
export default async function WaiterPage() {
  const identity = await getStaffIdentity();
  if (!identity) redirect('/login');
  // Match the existing Service navigation and order page permission gate.
  if (!can(identity, 'order.mark_served')) redirect('/');
  const supabase = await createClient();

  let acknowledgements = supabase.from('service_requests').select('id').eq('status', 'acknowledged');
  if (identity?.branchId) acknowledgements = acknowledgements.eq('branch_id', identity.branchId);

  const [work, floor, ack] = await Promise.all([
    supabase
      .from('v_waiter_worklist')
      .select('*')
      .order('priority', { ascending: true })
      .order('since', { ascending: true }),
    supabase
      .from('v_floor_plan')
      .select(
        'table_id, label, state, session_status, session_id, bill_requested_at, items_total, ordering_disabled, running_total_paise, items_outstanding, occupied_minutes, waiter_id',
      )
      .order('label'),
    acknowledgements,
  ]);

  return (
    <Worklist
      staffId={identity?.staffId ?? ''}
      staffName={identity?.fullName ?? ''}
      branchId={identity?.branchId ?? ''}
      initialTasks={(work.data ?? []) as Task[]}
      initialTables={(floor.data ?? []) as FloorTable[]}
      canCollectCash={identity ? can(identity, 'payment.collect_cash') : false}
      canManageRequests={identity ? can(identity, 'ops.resolve_complaints') || can(identity, 'table.assign_waiter') : false}
      initialAcknowledged={(ack.data ?? []).map((row) => row.id)}
      initialReadFailed={Boolean(work.error || floor.error || ack.error)}
    />
  );
}
