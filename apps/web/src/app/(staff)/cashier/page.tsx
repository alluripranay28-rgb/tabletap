import { createClient } from '@/lib/supabase/server';
import { can, getStaffIdentity } from '@/lib/auth';
import { CashierBoard } from './board';
import { readDesk } from './desk-read';
import './desk.css';
import type { AwaitingRow, CashRow, PaymentRow, QueueRow } from './types';

export const dynamic = 'force-dynamic';

/**
 * Billing (requirements 22, 24, 25, 26, 45).
 *
 * Fetched on the server so a counter screen is populated before JavaScript
 * runs, then handed to the client component for live updates. Every query
 * here runs under the cashier's own JWT, so the policies in 0020 decide what
 * comes back — this page names no restaurant or branch of its own.
 */
export default async function CashierPage() {
  const identity = await getStaffIdentity();
  const supabase = await createClient();

  const [queue, awaiting, payments, cash, desk] = await Promise.all([
    supabase.from('v_cashier_queue').select('*').order('bill_requested_at', { ascending: true }),
    // Tables that asked for the bill and have no invoice yet. The same view
    // the guest reads, which is why the cashier's count and the guest's
    // "still to be served" can never disagree.
    supabase
      .from('v_session_bill_preview')
      .select(
        'session_id, table_label, bill_requested_at, total_items, served_items, outstanding_items, billing_eligible, estimated_total_paise',
      )
      .not('bill_requested_at', 'is', null)
      .is('invoice_id', null)
      .order('bill_requested_at', { ascending: true }),
    supabase
      .from('payments')
      .select('*')
      .in('status', ['requested', 'awaiting_verification'])
      .order('created_at', { ascending: true }),
    supabase
      .from('cash_collections')
      .select('id, invoice_id, session_id, amount_due_paise, requested_at, status')
      .eq('status', 'requested')
      .order('requested_at', { ascending: true }),
    readDesk(supabase, identity?.branchId ?? ''),
  ]);

  return (
    <CashierBoard
      branchId={identity?.branchId ?? ''}
      initialQueue={(queue.data ?? []) as QueueRow[]}
      initialAwaiting={(awaiting.data ?? []) as AwaitingRow[]}
      initialPayments={(payments.data ?? []) as PaymentRow[]}
      initialCash={(cash.data ?? []) as CashRow[]}
      initialDesk={desk}
      restaurantName={identity?.restaurantName ?? 'TableTap'}
      branchName={identity?.branchName ?? null}
      canOverride={identity ? can(identity, 'bill.override_eligibility') : false}
      permissions={{
        discount: can(identity, 'bill.discount'),
        void: can(identity, 'bill.void'),
        card: can(identity, 'payment.collect_cash') && can(identity, 'bill.generate'),
        transfer: can(identity, 'table.transfer'),
        merge: can(identity, 'table.merge'),
        shift: can(identity, 'ops.manage_shift'),
      }}
    />
  );
}
