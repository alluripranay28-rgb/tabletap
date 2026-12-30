/** Row shapes the billing screen reads. Kept apart so the server page and the
 *  client board cannot drift from one another. */

export type QueueRow = {
  invoice_id: string;
  session_id: string;
  invoice_number: string;
  table_label: string;
  status: string;
  total_paise: number;
  paid_paise: number;
  balance_paise: number;
  issued_at: string | null;
  bill_requested_at: string | null;
  pending_verifications: number;
  pending_cash_requests: number;
  open_splits: number;
  cashier_held_at?: string | null;
};

/** A table that has asked for its bill and has no invoice yet. */
export type AwaitingRow = {
  session_id: string;
  table_label: string;
  bill_requested_at: string | null;
  total_items: number;
  served_items: number;
  outstanding_items: number;
  billing_eligible: boolean;
  estimated_total_paise: number;
};

export type PaymentRow = {
  id: string;
  invoice_id: string;
  session_id: string;
  payment_reference: string;
  method: string;
  status: string;
  amount_paise: number;
  upi_intent_url: string | null;
  upi_vpa_snapshot: string | null;
  upi_payee_snapshot: string | null;
  claimed_at: string | null;
  claimed_utr: string | null;
  claimed_note: string | null;
  created_at: string;
};

export type CashRow = {
  id: string;
  invoice_id: string;
  session_id: string;
  amount_due_paise: number;
  requested_at: string;
  status: string;
};

export type FloorRow = {
  table_id: string;
  branch_id: string;
  label: string;
  zone: string | null;
  state: string;
  ordering_disabled: boolean;
  session_id: string | null;
  running_total_paise: number;
  items_total: number;
  items_outstanding: number;
};
export type CashierBranch = { id: string; name: string; timezone: string };
export type DailySalesRow = { branch_id: string; business_date: string; paid_invoices: number };
export type DailyCollectionRow = { branch_id: string; business_date: string; collected_paise: number };
export type CashierTotals = { collectedPaise: number; paidInvoices: number };
