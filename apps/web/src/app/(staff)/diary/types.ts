export type DiaryRow = {
  reservation_id: string;
  reference: string;
  guest_name: string;
  guest_phone: string | null;
  guest_count: number;
  reserved_for: string;
  hold_until: string;
  status: 'pending' | 'confirmed' | 'seated' | 'completed' | 'cancelled' | 'no_show' | 'expired';
  occasion: string | null;
  special_requirements: string | null;
  table_id: string | null;
  table_label: string | null;
  table_seats: number | null;
  seated_session_id: string | null;
  minutes_late: number;
  hold_expired: boolean;
  table_free_now: boolean | null;
};

export type TableOption = { id: string; label: string; seats: number };
