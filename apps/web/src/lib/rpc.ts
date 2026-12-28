import type { SupabaseClient } from '@supabase/supabase-js';

/**
 * Typed wrappers for the database's transactional entry points.
 *
 * Nothing in the UI writes to orders, invoices or payments directly. Those
 * paths have to validate a geofence, re-read live prices, allocate a document
 * number and collapse duplicates in one transaction, which is why they live
 * in migrations 0022–0024 as SECURITY DEFINER functions. These wrappers are
 * the only sanctioned way to reach them.
 */

export type CartLine = {
  item_id: string;
  variant_id?: string | null;
  quantity: number;
  addon_ids?: string[];
  instructions?: string | null;
};

/**
 * A union, because the idempotent branch of place_order genuinely returns
 * less: when a submission is a repeat it identifies the original order and
 * stops, without re-deriving a total or a promised time. Typing it as one
 * wide object would invite the UI to read fields that are not there.
 */
export type PlaceOrderResult =
  | { duplicate: true; order_id: string; order_number: number }
  | {
      duplicate: false;
      order_id: string;
      order_number: number;
      sequence: number;
      subtotal_paise: number;
      promised_minutes: number;
      geo_verdict: string;
      items: Array<{ order_item_id: string; name: string; quantity: number; line_total_paise: number }>;
    };

/**
 * Errors from these functions carry a `hint` naming the specific rule that
 * stopped the call ('geofence:outside_geofence', 'items_not_served',
 * 'reference_already_used', …). The UI should branch on the hint, never on
 * the message text.
 */
export class RpcError extends Error {
  constructor(
    message: string,
    readonly hint: string | null,
    readonly code: string | null,
  ) {
    super(message);
    this.name = 'RpcError';
  }
}

async function call<T>(client: SupabaseClient, fn: string, args: Record<string, unknown>): Promise<T> {
  const { data, error } = await client.rpc(fn, args);
  if (error) throw new RpcError(error.message, error.hint ?? null, error.code ?? null);
  return data as T;
}

// --- guest-facing -----------------------------------------------------

export const placeOrder = (
  client: SupabaseClient,
  args: {
    sessionId: string;
    clientRequestId: string;
    items: CartLine[];
    latitude?: number | null;
    longitude?: number | null;
    accuracy?: number | null;
    instructions?: string | null;
  },
) =>
  call<PlaceOrderResult>(client, 'place_order', {
    p_session_id: args.sessionId,
    p_client_request_id: args.clientRequestId,
    p_items: args.items,
    p_latitude: args.latitude ?? null,
    p_longitude: args.longitude ?? null,
    p_accuracy: args.accuracy ?? null,
    p_instructions: args.instructions ?? null,
  });

/**
 * `escalated` means no waiter could be held responsible — nobody on duty, or
 * nobody assigned — so the managers were told instead. It is not a failure,
 * and the guest should not be shown a different outcome because of it.
 */
export type ServiceRequestResult =
  | { duplicate: true; service_request_id: string }
  | { duplicate: false; service_request_id: string; assigned_waiter_id: string | null; escalated: boolean };

export const createServiceRequest = (
  client: SupabaseClient,
  sessionId: string,
  requestTypeId: string,
  note?: string,
) =>
  call<ServiceRequestResult>(client, 'create_service_request', {
    p_session_id: sessionId,
    p_request_type_id: requestTypeId,
    p_note: note ?? null,
  });

export type RequestBillResult =
  | { already_requested: true; session_id: string; requested_at: string }
  | { already_requested: false; session_id: string; notified_waiter_id: string | null };

export const requestBill = (client: SupabaseClient, sessionId: string) =>
  call<RequestBillResult>(client, 'request_bill', {
    p_session_id: sessionId,
  });

export type UpiPaymentRequest = {
  payment_id: string;
  payment_reference: string;
  amount_paise: number;
  upi_intent_url: string;
  payee_name: string;
  superseded: boolean;
};

export const createUpiPaymentRequest = (client: SupabaseClient, invoiceId: string, splitId?: string) =>
  call<UpiPaymentRequest>(client, 'create_upi_payment_request', {
    p_invoice_id: invoiceId,
    p_split_id: splitId ?? null,
  });

export const claimUpiPayment = (client: SupabaseClient, paymentId: string, utr?: string, note?: string) =>
  call<{ payment_id: string; status: string; already: boolean }>(client, 'claim_upi_payment', {
    p_payment_id: paymentId,
    p_utr: utr ?? null,
    p_note: note ?? null,
  });

export const requestCashPayment = (client: SupabaseClient, invoiceId: string, splitId?: string) =>
  call<{ cash_collection_id: string; amount_due_paise: number }>(client, 'request_cash_payment', {
    p_invoice_id: invoiceId,
    p_split_id: splitId ?? null,
  });

export type InvoiceSplit = {
  id: string;
  split_number: number;
  label: string;
  amount_paise: number;
  payment_reference: string;
};

/** Module 20. The strategy decides which of the last two arguments matters:
 *  'equal' wants a number of ways, the other two want the parts. */
export const splitInvoice = (
  client: SupabaseClient,
  invoiceId: string,
  strategy: 'equal' | 'by_items' | 'custom',
  ways?: number,
  parts?: unknown,
) =>
  call<{ invoice_id: string; strategy: string; splits: InvoiceSplit[] }>(client, 'split_invoice', {
    p_invoice_id: invoiceId,
    p_strategy: strategy,
    p_ways: ways ?? null,
    p_parts: parts ?? null,
  });

export const clearInvoiceSplits = (client: SupabaseClient, invoiceId: string) =>
  call<{ cleared: number }>(client, 'clear_invoice_splits', { p_invoice_id: invoiceId });

// --- the review link (module 28) --------------------------------------

export const setReviewLink = (client: SupabaseClient, branchId: string, url: string, enabled: boolean) =>
  call<{ review_url: string | null; enabled: boolean }>(client, 'set_review_link', {
    p_branch_id: branchId, p_url: url, p_enabled: enabled,
  });

export const reviewClickSummary = (client: SupabaseClient, branchId: string, from?: string, to?: string) =>
  call<{
    enabled: boolean; has_link: boolean; from: string; to: string;
    opened: number; receipts_with_link: number; by_source: Record<string, number>;
  }>(client, 'review_click_summary', {
    p_branch_id: branchId, p_from: from ?? null, p_to: to ?? null,
  });

// --- attendance and performance (module 48) --------------------------

export type AttendanceRow = {
  staff_id: string; full_name: string; role: string; is_on_duty: boolean;
  days_present: number; sessions_count: number;
  minutes_worked: number; minutes_auto_capped: number;
  first_in: string | null; last_out: string | null; still_open: number;
  items_served: number; tables_served: number; requests_handled: number;
  avg_response_seconds: number | null;
  cash_collected_paise: number; payments_verified: number;
};

export type AttendanceDay = {
  business_date: string; sessions: number; minutes: number;
  first_in: string | null; last_out: string | null;
  capped: boolean; corrected: boolean; open_session_id: string | null;
};

export const staffAttendance = (client: SupabaseClient, branchId: string, from?: string, to?: string) =>
  call<AttendanceRow[]>(client, 'staff_attendance', {
    p_branch_id: branchId, p_from: from ?? null, p_to: to ?? null,
  });

export const staffAttendanceDays = (client: SupabaseClient, staffId: string, from?: string, to?: string) =>
  call<AttendanceDay[]>(client, 'staff_attendance_days', {
    p_staff_id: staffId, p_from: from ?? null, p_to: to ?? null,
  });

export const correctDutySession = (
  client: SupabaseClient, sessionId: string,
  startedAt: string | null, endedAt: string | null, reason: string,
) =>
  call<{ session_id: string; duration_minutes: number | null }>(client, 'correct_duty_session', {
    p_session_id: sessionId, p_started_at: startedAt, p_ended_at: endedAt, p_reason: reason,
  });

// --- shifts and the end of the day (module 49) ------------------------

export const openShift = (client: SupabaseClient, branchId: string, label?: string, openingPaise = 0) =>
  call<{ shift_id: string; already_open: boolean }>(client, 'open_shift', {
    p_branch_id: branchId, p_label: label ?? null, p_opening_cash: openingPaise,
  });

export const recordCashMovement = (
  client: SupabaseClient, shiftId: string,
  direction: 'in' | 'out',
  kind: 'float_in' | 'bank_drop' | 'petty_cash' | 'refund_paid' | 'tip_out' | 'correction',
  amountPaise: number, reason: string, reference?: string,
) =>
  call<{ movement_id: string; expected_cash_paise: number }>(client, 'record_cash_movement', {
    p_shift_id: shiftId, p_direction: direction, p_kind: kind,
    p_amount: amountPaise, p_reason: reason, p_reference: reference ?? null,
  });

export const closeShift = (client: SupabaseClient, shiftId: string, countedPaise: number, reason?: string) =>
  call<{
    shift_id: string; expected_cash_paise: number; counted_cash_paise: number;
    variance_paise: number; approval_request_id: string | null; already_closed?: boolean;
  }>(client, 'close_shift', {
    p_shift_id: shiftId, p_counted_cash: countedPaise, p_reason: reason ?? null,
  });

export type DayClosePreview = {
  branch_id: string;
  business_date: string;
  already_closed: boolean;
  sales: {
    gross_paise: number; discounts_paise: number; complimentary_paise: number;
    tax_paise: number; service_charge_paise: number; net_paise: number; invoices: number;
  };
  collections: { upi_paise: number; cash_paise: number; other_paise: number };
  covers: number;
  blockers: {
    open_sessions: number; unpaid_invoices: number; unpaid_amount_paise: number;
    open_shifts: number; pending_verifications: number; unresolved_complaints: number;
  };
};

export const dayClosePreview = (client: SupabaseClient, branchId: string, date?: string) =>
  call<DayClosePreview>(client, 'day_close_preview', {
    p_branch_id: branchId, p_date: date ?? null,
  });

export const closeDay = (client: SupabaseClient, branchId: string, date?: string,
                         forceReason?: string, notes?: string) =>
  call<{
    closing_id: string; business_date: string; forced: boolean;
    net_sales_paise: number; cash_variance_paise: number;
  }>(client, 'close_day', {
    p_branch_id: branchId, p_date: date ?? null,
    p_force_reason: forceReason ?? null, p_notes: notes ?? null,
  });

// --- staff-facing -----------------------------------------------------

export const adjustOrderEta = (client: SupabaseClient, orderId: string, remainingMinutes: number) =>
  call<{ order_id: string; estimated_ready_at: string }>(client, 'adjust_order_eta', {
    p_order_id: orderId, p_minutes_remaining: remainingMinutes,
  });

export const updateKitchenItemStatus = (
  client: SupabaseClient,
  orderItemId: string,
  status: 'accepted' | 'preparing' | 'ready',
) =>
  call<{ order_item_id: string; status: string; notified_waiter_id: string | null }>(
    client,
    'update_kitchen_item_status',
    { p_order_item_id: orderItemId, p_status: status },
  );

export const markItemServed = (client: SupabaseClient, orderItemId: string) =>
  call<{ order_item_id: string; claimed_table: boolean; billing_eligible: boolean; outstanding_items: number }>(
    client,
    'mark_item_served',
    { p_order_item_id: orderItemId },
  );

export const resolveServiceRequest = (
  client: SupabaseClient,
  requestId: string,
  action: 'acknowledge' | 'complete' | 'cancel',
) => call<{ service_request_id: string; action: string }>(client, 'resolve_service_request', {
  p_request_id: requestId,
  p_action: action,
});

export const setDutyStatus = (client: SupabaseClient, onDuty: boolean, handoverTo?: string, note?: string) =>
  call<{ is_on_duty: boolean; tables_handed_over?: number; already: boolean }>(client, 'set_duty_status', {
    p_on_duty: onDuty,
    p_handover_to_staff_id: handoverTo ?? null,
    p_note: note ?? null,
  });

export type IssueInvoiceResult =
  | { already_issued: true; invoice_id: string }
  | {
      already_issued: false;
      invoice_id: string;
      invoice_number: string;
      total_paise: number;
      overridden: boolean;
    };

export const issueInvoice = (client: SupabaseClient, sessionId: string, overrideReason?: string) =>
  call<IssueInvoiceResult>(client, 'issue_invoice', {
    p_session_id: sessionId,
    p_override_reason: overrideReason ?? null,
  });

export type VerifyPaymentResult =
  | { already: true; payment_id: string; status: 'verified' }
  | {
      already: false;
      payment_id: string;
      status: 'verified' | 'rejected';
      invoice_status: string;
      balance_paise: number;
    };

/**
 * The only way a payment becomes `verified`.
 *
 * Approving requires a bank or UPI reference and rejecting requires a reason;
 * both are enforced in the function, not here, so a caller that forgets gets
 * a hint ('bank_reference_required', 'rejection_reason_required') rather than
 * a silent half-settlement.
 */
export const verifyPayment = (
  client: SupabaseClient,
  paymentId: string,
  approve: boolean,
  bankReference?: string,
  note?: string,
) =>
  call<VerifyPaymentResult>(client, 'verify_payment', {
    p_payment_id: paymentId,
    p_approve: approve,
    p_bank_reference: bankReference ?? null,
    p_note: note ?? null,
  });

export type CashCollectionResult =
  | { already: true; cash_collection_id: string }
  | {
      already: false;
      cash_collection_id: string;
      payment_id: string;
      change_paise: number;
      invoice_status: string;
      balance_paise: number;
    };

export const confirmCashCollection = (client: SupabaseClient, collectionId: string, receivedPaise: number) =>
  call<CashCollectionResult>(client, 'confirm_cash_collection', {
    p_collection_id: collectionId,
    p_amount_received_paise: receivedPaise,
  });

export type BillDiscountResult =
  | {
      applied: true;
      discount_id: string;
      amount_paise: number;
      total_paise: number;
      balance_paise: number;
    }
  | { applied: false; approval_request_id: string; amount_paise: number; reason: string };

/** `value` is basis points when kind is 'percent', paise when it is 'flat'. */
export const applyBillDiscount = (
  client: SupabaseClient,
  invoiceId: string,
  kind: 'percent' | 'flat',
  value: number,
  reason: string,
) =>
  call<BillDiscountResult>(client, 'apply_bill_discount', {
    p_invoice_id: invoiceId,
    p_kind: kind,
    p_value: value,
    p_reason: reason,
  });

/**
 * A code a guest hands over. It may be a one-off coupon or the public code of
 * an offer, and the person at the till does not know which — so there is one
 * call, not two.
 *
 * A refusal is data, not an error: a mistyped voucher is a normal thing at a
 * till, and `reason` is written to be shown to the person holding it.
 */
export type RedeemCodeResult =
  | {
      applied: true;
      discount_id: string;
      amount_paise: number;
      total_paise: number;
      balance_paise: number;
      offer_name: string;
    }
  | { applied: false; reason: string };

export const redeemCode = (client: SupabaseClient, invoiceId: string, code: string) =>
  call<RedeemCodeResult>(client, 'redeem_code', { p_invoice_id: invoiceId, p_code: code });

export type RedeemPointsResult =
  | {
      applied: true;
      discount_id: string;
      amount_paise: number;
      points_left: number;
      total_paise: number;
      balance_paise: number;
    }
  | { applied: false; reason: string };

export const redeemLoyaltyPoints = (client: SupabaseClient, invoiceId: string, points: number) =>
  call<RedeemPointsResult>(client, 'redeem_loyalty_points', {
    p_invoice_id: invoiceId,
    p_points: points,
  });

export const awardLoyaltyPoints = (client: SupabaseClient, invoiceId: string) =>
  call<{ awarded: boolean; points?: number; reason?: string }>(client, 'award_loyalty_points', {
    p_invoice_id: invoiceId,
  });

export const transferTable = (
  client: SupabaseClient,
  sessionId: string,
  toTableId: string,
  reason?: string,
  waiterFollows = true,
) =>
  call<{ from_table: string; to_table: string; waiter_id: string | null }>(client, 'transfer_table', {
    p_session_id: sessionId,
    p_to_table_id: toTableId,
    p_reason: reason ?? null,
    p_waiter_follows: waiterFollows,
  });

export const mergeSessions = (client: SupabaseClient, sessionIds: string[], reason?: string) =>
  call<{ session_group_id: string; session_count: number }>(client, 'merge_sessions', {
    p_session_ids: sessionIds,
    p_reason: reason ?? null,
  });

export const completeTableCleaning = (client: SupabaseClient, taskId: string) =>
  call<{ task_id: string; table_id: string }>(client, 'complete_table_cleaning', { p_task_id: taskId });

export const unmergeSessionGroup = (client: SupabaseClient, sessionGroupId: string, reason?: string) =>
  call<{ session_group_id: string; sessions_released: number }>(client, 'unmerge_session_group', {
    p_group_id: sessionGroupId,
    p_reason: reason ?? null,
  });

// --- floor controls (0026) --------------------------------------------

/**
 * Pausing requires ops.pause_ordering and a reason, and is the only way to
 * reach the emergency columns: 0026 revokes column-level UPDATE on them from
 * the client roles, because the branches policy also admits config.branding
 * and config.geofence holders and RLS cannot tell those apart per column.
 */
export const setOrderingPause = (client: SupabaseClient, branchId: string, paused: boolean, reason?: string) =>
  call<{ branch_id: string; ordering_paused: boolean; reason: string | null; already: boolean }>(
    client,
    'set_ordering_pause',
    { p_branch_id: branchId, p_paused: paused, p_reason: reason ?? null },
  );

export const setCustomerAnnouncement = (client: SupabaseClient, branchId: string, message: string | null) =>
  call<{ branch_id: string; announcement: string | null; cleared: boolean }>(
    client,
    'set_customer_announcement',
    { p_branch_id: branchId, p_message: message },
  );

export const assignTableWaiter = (
  client: SupabaseClient,
  sessionId: string,
  waiterId: string,
  reason?: string,
) =>
  call<{ session_id: string; waiter_id: string; previous_waiter_id: string | null; already: boolean }>(
    client,
    'assign_table_waiter',
    { p_session_id: sessionId, p_waiter_id: waiterId, p_reason: reason ?? null },
  );


// --- corrections (0027) ----------------------------------------------
//
// Each of these either does the thing or comes back with an approval request
// id, because over a ceiling the owner decides. The union makes the caller
// handle both: a screen that assumes success would tell a manager an item was
// cancelled when it is actually waiting on someone else.

export type CancelItemResult =
  | { cancelled: true; item_id: string; after_prep: boolean; order_closed: boolean }
  | { cancelled: false; item_id: string; approval_request_id: string; reason: string }
  | { item_id: string; already: true };

export const rejectKitchenOrder = (client: SupabaseClient, orderId: string, reason: string) =>
  call<{ order_id: string; rejected_items: number; already: boolean }>(client, 'reject_kitchen_order', {
    p_order_id: orderId, p_reason: reason,
  });

export const cancelOrderItem = (client: SupabaseClient, itemId: string, reason: string) =>
  call<CancelItemResult>(client, 'cancel_order_item', { p_item_id: itemId, p_reason: reason });

export const cancelOrder = (client: SupabaseClient, orderId: string, reason: string) =>
  call<{
    order_id: string;
    cancelled_items: number;
    awaiting_approval: number;
    approval_request_ids: string[];
  }>(client, 'cancel_order', { p_order_id: orderId, p_reason: reason });

export const voidInvoice = (client: SupabaseClient, invoiceId: string, reason: string) =>
  call<{ invoice_id: string; invoice_number?: string; already: boolean }>(client, 'void_invoice', {
    p_invoice_id: invoiceId,
    p_reason: reason,
  });

export type ReopenInvoiceResult =
  | { reopened: true; invoice_id: string; invoice_number: string; paid_paise: number }
  | { reopened: false; invoice_id: string; approval_request_id: string; reason: string }
  | { invoice_id: string; already: true };

export const reopenInvoice = (client: SupabaseClient, invoiceId: string, reason: string) =>
  call<ReopenInvoiceResult>(client, 'reopen_invoice', {
    p_invoice_id: invoiceId,
    p_reason: reason,
  });

export const reissueInvoice = (client: SupabaseClient, invoiceId: string) =>
  call<{
    invoice_id: string;
    invoice_number: string;
    status: string;
    total_paise: number;
    balance_paise: number;
  }>(client, 'reissue_invoice', { p_invoice_id: invoiceId });

export type RefundMethod =
  | 'upi_manual'
  | 'cash'
  | 'bank_transfer'
  | 'credit_note'
  | 'gateway_api'
  | 'manual_outside_platform';

export const requestRefund = (
  client: SupabaseClient,
  invoiceId: string,
  amountPaise: number,
  method: RefundMethod,
  reason: string,
  paymentId?: string,
) =>
  call<{
    refund_id: string;
    refund_reference: string;
    amount_paise: number;
    needs_approval: boolean;
    approval_request_id: string | null;
  }>(client, 'request_refund', {
    p_invoice_id: invoiceId,
    p_amount_paise: amountPaise,
    p_method: method,
    p_reason: reason,
    p_payment_id: paymentId ?? null,
  });

export const completeRefund = (client: SupabaseClient, refundId: string, settlement?: string) =>
  call<{
    refund_id: string;
    amount_paise: number;
    invoice_refunded_paise: number;
    invoice_status: string;
    already: boolean;
  }>(client, 'complete_refund', { p_refund_id: refundId, p_settlement: settlement ?? null });

export const rejectRefund = (client: SupabaseClient, refundId: string, reason: string) =>
  call<{ refund_id: string; status: 'rejected' }>(client, 'reject_refund', {
    p_refund_id: refundId,
    p_reason: reason,
  });

export type DisputeKind =
  | 'rejected_upi'
  | 'duplicate_payment'
  | 'wrong_amount'
  | 'not_credited'
  | 'billing_dispute'
  | 'chargeback'
  | 'other';

export const raisePaymentDispute = (
  client: SupabaseClient,
  invoiceId: string,
  kind: DisputeKind,
  description: string,
  paymentId?: string,
  amountPaise?: number,
) =>
  call<{ dispute_id: string; kind: DisputeKind; status: 'open' }>(client, 'raise_payment_dispute', {
    p_invoice_id: invoiceId,
    p_kind: kind,
    p_description: description,
    p_payment_id: paymentId ?? null,
    p_amount_paise: amountPaise ?? null,
  });

export const resolvePaymentDispute = (
  client: SupabaseClient,
  disputeId: string,
  outcome: 'resolved' | 'rejected' | 'escalated' | 'investigating',
  resolution: string,
) =>
  call<{ dispute_id: string; status: string; already: boolean }>(client, 'resolve_payment_dispute', {
    p_dispute_id: disputeId,
    p_outcome: outcome,
    p_resolution: resolution,
  });

export type ComplaintKind =
  | 'delayed_service'
  | 'delayed_food'
  | 'wrong_item'
  | 'food_quality'
  | 'hygiene'
  | 'staff_behaviour'
  | 'billing'
  | 'payment'
  | 'ambience'
  | 'other';

export const raiseComplaint = (
  client: SupabaseClient,
  sessionId: string,
  kind: ComplaintKind,
  description: string,
  severity: 1 | 2 | 3 | 4 = 2,
  orderItemId?: string,
) =>
  call<{ complaint_id: string; reference: string; status: 'open' }>(client, 'raise_complaint', {
    p_session_id: sessionId,
    p_kind: kind,
    p_description: description,
    p_severity: severity,
    p_order_item_id: orderItemId ?? null,
  });

export const resolveComplaint = (
  client: SupabaseClient,
  complaintId: string,
  resolution: string,
  opts?: { discountPaise?: number; complimentaryPaise?: number; replacement?: boolean },
) =>
  call<{
    complaint_id: string;
    reference: string;
    recovery_cost_paise: number;
    already: boolean;
  }>(client, 'resolve_complaint', {
    p_complaint_id: complaintId,
    p_resolution: resolution,
    p_discount_paise: opts?.discountPaise ?? 0,
    p_complimentary_paise: opts?.complimentaryPaise ?? 0,
    p_replacement: opts?.replacement ?? false,
  });

/**
 * `acts_on_its_own` says whether approving was enough. A refund has a holding
 * row that complete_refund will now accept; everything else only clears the
 * way, and the person who asked re-runs their action.
 */
export type DecideApprovalResult =
  | {
      request_id: string;
      status: 'approved' | 'rejected';
      request_type: string;
      subject_table: string | null;
      subject_id: string | null;
      acts_on_its_own: boolean;
      already: false;
    }
  | { request_id: string; status: string; already: true; expired_at?: string };

export const decideApproval = (
  client: SupabaseClient,
  requestId: string,
  approve: boolean,
  reason?: string,
) =>
  call<DecideApprovalResult>(client, 'decide_approval', {
    p_request_id: requestId,
    p_approve: approve,
    p_reason: reason ?? null,
  });


// --- complimentary items (0029) --------------------------------------

export type ComplimentaryResult =
  | { applied: true; item_id: string; amount_paise: number; given_total_paise: number }
  | { applied: false; item_id: string; approval_request_id: string; amount_paise: number; reason: string }
  | { item_id: string; already: true };

export const markItemComplimentary = (client: SupabaseClient, itemId: string, reason: string) =>
  call<ComplimentaryResult>(client, 'mark_item_complimentary', {
    p_item_id: itemId,
    p_reason: reason,
  });


export const setCashierBillHold = (client: SupabaseClient, invoiceId: string, hold: boolean) =>
  call<{ held: boolean }>(client, 'set_cashier_bill_hold', {
    p_invoice_id: invoiceId, p_hold: hold,
  });

export const recordCardPayment = (client: SupabaseClient, invoiceId: string, expectedPaise: number, reference: string, splitId?: string) =>
  call<{ payment_id: string; already: boolean; invoice_status: string; balance_paise: number }>(client, 'record_card_payment', {
    p_invoice_id: invoiceId, p_expected_paise: expectedPaise,
    p_terminal_reference: reference, p_split_id: splitId ?? null,
  });
