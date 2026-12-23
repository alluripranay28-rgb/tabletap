import { createClient } from '@/lib/supabase/server';
import { can, getStaffIdentity } from '@/lib/auth';
import { Card, EmptyState, Money, NotBuiltYet, Pill } from '@/components/ui';
import { FloorBoard } from './floor-board';
import { BillsBoard } from './bills-board';
import { Complaints, type ComplaintRow } from './complaints';
import type { BillRow, BranchControls, FloorRow, WaiterOption } from './types';

export const dynamic = 'force-dynamic';

/**
 * Manager dashboard (requirements 12, 16, 18, 19, 38, 43).
 *
 * A manager with no branch of their own oversees the whole restaurant, and
 * the floor plan has to be the floor of somewhere, so it falls back to the
 * primary branch. Choosing between branches needs the branch switcher that
 * requirement 53 describes, which is not built.
 */
export default async function ManagerPage() {
  const identity = await getStaffIdentity();
  const supabase = await createClient();

  let branchId = identity?.branchId ?? null;
  if (!branchId) {
    const { data } = await supabase
      .from('branches')
      .select('id')
      .eq('is_active', true)
      .order('is_primary', { ascending: false })
      .limit(1)
      .maybeSingle();
    branchId = data?.id ?? null;
  }

  if (!identity || !branchId) {
    return (
      <EmptyState
        title="No branch to show"
        body="This account is not attached to an active branch."
      />
    );
  }

  const [
    { data: floor },
    { data: waiters },
    { data: branch },
    { data: bills },
    { data: refunds },
    { data: approvals },
    { data: complaints },
  ] = await Promise.all([
      supabase.from('v_floor_plan').select('*').eq('branch_id', branchId).order('label'),
      supabase
        .from('staff')
        .select('id, full_name, is_on_duty')
        .eq('role', 'waiter')
        .eq('is_active', true)
        .order('full_name'),
      supabase
        .from('branches')
        .select('id, ordering_paused, ordering_paused_reason, customer_announcement')
        .eq('id', branchId)
        .single(),
      supabase.from('v_recent_bills').select('*').eq('branch_id', branchId).order('issued_at'),
      supabase
        .from('refunds')
        .select(
          'id, invoice_id, refund_reference, amount_paise, method, status, reason, approval_request_id, invoices(invoice_number)',
        )
        .in('status', ['pending', 'approved'])
        .order('created_at'),
      // Only the manager's own asks reach them now: 0028 narrowed the read on
      // approval_requests to the asker and whoever can decide.
      supabase
        .from('approval_requests')
        .select('id, request_type, amount_paise, reason, requested_at')
        .eq('status', 'pending')
        .order('requested_at'),
      supabase
        .from('complaints')
        .select(
          'id, reference, kind, severity, source, description, status, created_at, resolution, discount_given_paise, complimentary_paise, recovery_cost_paise, replacement_ordered',
        )
        .eq('branch_id', branchId)
        .order('severity')
        .order('created_at', { ascending: false })
        .limit(50),
    ]);

  return (
    <div className="space-y-6">
      <FloorBoard
        branchId={branchId}
        initialTables={(floor ?? []) as FloorRow[]}
        initialWaiters={(waiters ?? []) as WaiterOption[]}
        initialBranch={
          (branch ?? {
            id: branchId,
            ordering_paused: false,
            ordering_paused_reason: null,
            customer_announcement: null,
          }) as BranchControls
        }
        can={{
          transfer: can(identity, 'table.transfer'),
          merge: can(identity, 'table.merge'),
          assign: can(identity, 'table.assign_waiter'),
          pause: can(identity, 'ops.pause_ordering'),
          announce: can(identity, 'ops.announce'),
        }}
      />

      <BillsBoard
        branchId={branchId}
        initialBills={(bills ?? []) as BillRow[]}
        initialPending={(refunds ?? []).map((r) => {
          const { invoices, ...rest } = r as typeof r & { invoices: { invoice_number: string } | null };
          return { ...rest, invoice_number: invoices?.invoice_number ?? '' };
        })}
        can={{
          reopen: can(identity, 'bill.reopen'),
          void: can(identity, 'bill.void'),
          refund: can(identity, 'payment.refund'),
          cancelItem: can(identity, 'order.cancel_item'),
          generate: can(identity, 'bill.generate'),
          discount: can(identity, 'bill.discount'),
          complimentary: can(identity, 'bill.complimentary'),
        }}
      />

      <div className="grid gap-6 lg:grid-cols-2">
        <Card title={`Your requests waiting on the owner (${approvals?.length ?? 0})`}>
          {!approvals?.length ? (
            <EmptyState title="Nothing pending" />
          ) : (
            <ul className="divide-y divide-ink-100">
              {approvals.map((a) => (
                <li key={a.id} className="py-2.5">
                  <div className="flex items-center gap-2">
                    <Pill tone="warn">{a.request_type.replace(/_/g, ' ')}</Pill>
                    {a.amount_paise && <Money paise={a.amount_paise} className="text-sm font-semibold" />}
                  </div>
                  <p className="mt-1 text-sm text-ink-600">{a.reason}</p>
                </li>
              ))}
            </ul>
          )}
        </Card>

        <Complaints
          branchId={branchId}
          initialRows={(complaints ?? []) as ComplaintRow[]}
          canResolve={can(identity, 'ops.resolve_complaints')}
        />
      </div>

      <NotBuiltYet
        what="The drag-and-drop floor-plan editor — tables sit in a grid, not at their stored pos_x/pos_y"
        modules="16"
        calls={[]}
      />
    </div>
  );
}
