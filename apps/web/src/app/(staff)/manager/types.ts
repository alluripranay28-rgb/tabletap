/** Row shapes the floor plan reads. */

export type FloorRow = {
  table_id: string;
  label: string;
  zone: string | null;
  seats: number;
  state: string;
  ordering_disabled: boolean;
  // Floor plan geometry (module 16). Null until somebody has laid the room
  // out in the editor, which is what makes the board fall back to its grid.
  pos_x: number | null;
  pos_y: number | null;
  shape: string;
  session_id: string | null;
  session_status: string | null;
  session_group_id: string | null;
  bill_requested_at: string | null;
  guest_count: number | null;
  waiter_id: string | null;
  waiter_name: string | null;
  waiter_on_duty: boolean | null;
  running_total_paise: number;
  items_total: number;
  items_outstanding: number;
  reservation_id: string | null;
  reserved_for_name: string | null;
  reserved_for: string | null;
  cleaning_task_id: string | null;
  cleaning_status: string | null;
  occupied_minutes: number | null;
};

export type WaiterOption = { id: string; full_name: string; is_on_duty: boolean };

export type BranchControls = {
  id: string;
  ordering_paused: boolean;
  ordering_paused_reason: string | null;
  customer_announcement: string | null;
};

export type BillRow = {
  invoice_id: string;
  session_id: string;
  invoice_number: string;
  table_label: string;
  status: string;
  total_paise: number;
  paid_paise: number;
  refunded_paise: number;
  balance_paise: number;
  issued_at: string | null;
  settled_at: string | null;
  voided_at: string | null;
  void_reason: string | null;
  reopened_at: string | null;
  reopen_reason: string | null;
  session_status: string;
  line_count: number;
  refunds_pending_paise: number;
  refunds_pending: number;
  disputes_open: number;
  refundable_paise: number;
};

/** A line on a reopened bill, with the order item it came from. */
export type BillLine = {
  id: string;
  order_item_id: string | null;
  description: string;
  quantity: number;
  gross_paise: number;
  is_complimentary: boolean;
  item_status: string | null;
};
