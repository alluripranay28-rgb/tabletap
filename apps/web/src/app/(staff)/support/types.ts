export type TicketRow = {
  ticket_id: string;
  restaurant_id: string;
  restaurant_name: string;
  ticket_number: string;
  subject: string;
  category: 'technical' | 'billing' | 'onboarding' | 'feature_request' | 'training' | 'other';
  priority: 'low' | 'normal' | 'high' | 'urgent';
  status: 'open' | 'awaiting_customer' | 'in_progress' | 'resolved' | 'closed';
  raised_by_name: string | null;
  assigned_admin_name: string | null;
  first_response_at: string | null;
  resolved_at: string | null;
  satisfaction_rating: number | null;
  created_at: string;
  message_count: number;
  last_message_at: string | null;
  last_reply_from_platform: boolean | null;
  first_response_minutes: number | null;
  waiting_minutes: number | null;
};

export type TicketMessage = {
  id: string;
  ticket_id: string;
  author_staff_id: string | null;
  author_admin_id: string | null;
  body: string;
  is_internal: boolean;
  created_at: string;
};

export const CATEGORIES: { value: TicketRow['category']; label: string }[] = [
  { value: 'technical', label: 'Something is broken' },
  { value: 'billing', label: 'Billing or subscription' },
  { value: 'onboarding', label: 'Getting set up' },
  { value: 'training', label: 'How do I…' },
  { value: 'feature_request', label: 'A request' },
  { value: 'other', label: 'Something else' },
];

export const PRIORITIES: { value: TicketRow['priority']; label: string; hint: string }[] = [
  { value: 'urgent', label: 'Urgent', hint: 'service has stopped' },
  { value: 'high', label: 'High', hint: 'working around it' },
  { value: 'normal', label: 'Normal', hint: 'needs sorting' },
  { value: 'low', label: 'Low', hint: 'whenever' },
];

export const OPEN_STATUSES = new Set(['open', 'awaiting_customer', 'in_progress']);
