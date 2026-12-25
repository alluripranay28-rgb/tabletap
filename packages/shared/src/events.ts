/**
 * Realtime event keys, mirroring the `notification_events` table and the
 * event_key values written to `realtime_events`.
 */
export const EVENT_KEYS = [
  'order.placed', 'order.additional', 'order.modified', 'order.cancelled', 'order.delayed', 'order.eta_updated',
  'item.accepted', 'item.preparing', 'item.ready', 'item.served',
  'service.requested', 'service.acknowledge', 'service.complete', 'service.unattended',
  'bill.requested', 'invoice.issued', 'invoice.discounted',
  'payment.verify_upi', 'payment.cash_requested', 'payment.verified', 'payment.rejected',
  'payment.disputed',
  'table.cleaning', 'table.available', 'table.transferred', 'tables.merged',
  'table.assigned',
  // Branch-wide, from set_ordering_pause and set_customer_announcement (0026).
  // A resume is not an order being placed, so it does not borrow order.placed.
  'ordering.paused', 'ordering.resumed', 'announcement.posted',
  'complaint.raised', 'approval.requested', 'approval.decided', 'duty.handover_required',
  // Corrections (0027). Every one of these is something being undone, which
  // is why none of them reuses the key of the act it reverses.
  'invoice.voided', 'invoice.reopened', 'refund.requested', 'refund.completed',
  'stock.low', 'reservation.due',
] as const;

export type EventKey = (typeof EVENT_KEYS)[number];

export type RealtimeEvent = {
  id: number;
  restaurant_id: string;
  branch_id: string;
  scope: 'branch' | 'session' | 'staff';
  scope_id: string | null;
  event_key: EventKey | string;
  subject_table: string | null;
  subject_id: string | null;
  payload: Record<string, unknown>;
  event_uid: string;
  occurred_at: string;
};

/** Channel names. Branch and session channels are never mixed. */
export const channels = {
  branch: (branchId: string) => `branch:${branchId}`,
  session: (sessionId: string) => `session:${sessionId}`,
  staff: (staffId: string) => `staff:${staffId}`,
};

export const ORDER_ITEM_STATUSES = [
  'pending', 'accepted', 'preparing', 'ready', 'served', 'cancelled',
] as const;
export type OrderItemStatus = (typeof ORDER_ITEM_STATUSES)[number];

/** The four statuses the customer is shown (module 8). */
export const CUSTOMER_STATUS_STEPS = [
  { key: 'pending', label: 'Order received' },
  { key: 'preparing', label: 'Preparing' },
  { key: 'ready', label: 'Ready' },
  { key: 'served', label: 'Served' },
] as const;
