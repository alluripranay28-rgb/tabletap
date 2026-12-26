export type BrandingRow = {
  id: string;
  name: string;
  /** The line under the name on the guest's welcome screen. */
  tagline: string | null;
  legal_name: string | null;
  contact_phone: string | null;
  contact_email: string | null;
  gstin: string | null;
  fssai_licence_no: string | null;
  logo_url: string | null;
  banner_url: string | null;
  brand_primary: string | null;
  brand_accent: string | null;
  menu_theme_key: string;
  welcome_message: string | null;
  default_locale: string;
  /** The owner's own figure, 0 to 5. NULL hides the stars on the welcome card. */
  rating: number | null;
  rating_count: number | null;
};

/** As 0002 declares it: day 0 is Sunday, times are 'HH:MM'. */
export type OpeningHourRow = { day: number; open: string; close: string };

export type BranchRow = {
  id: string;
  name: string;
  operating_hours: OpeningHourRow[] | null;
  timezone: string;
  address_line1: string | null;
  address_line2?: string | null;
  state?: string | null;
  postal_code?: string | null;
  gstin?: string | null;
  city: string | null;
  latitude: number | null;
  longitude: number | null;
  geofence_radius_m: number;
  geofence_enabled: boolean;
  geofence_max_accuracy_m: number;
  google_review_url: string | null;
  google_review_enabled: boolean;
};

export type UpiRow = {
  id: string;
  branch_id: string;
  upi_vpa: string;
  payee_name: string;
  merchant_code: string | null;
  upi_enabled: boolean;
  cash_enabled: boolean;
};

export type WhatsAppRow = {
  restaurant_id: string;
  automation_enabled: boolean;
  send_order_confirmation: boolean;
  send_prep_updates: boolean;
  send_bill_notification: boolean;
  send_payment_receipt: boolean;
  send_cancellation: boolean;
  send_refund_confirmation: boolean;
  send_thank_you: boolean;
  send_review_request: boolean;
  send_promotions: boolean;
  max_promos_per_customer_per_week: number;
  promo_quiet_hours_from: string;
  promo_quiet_hours_to: string;
  paused_by_admin: boolean;
  paused_reason: string | null;
};

export const LOCALES = [
  ['en', 'English'],
  ['hi', 'हिन्दी'],
  ['te', 'తెలుగు'],
  ['ta', 'தமிழ்'],
  ['kn', 'ಕನ್ನಡ'],
  ['ml', 'മലയാളം'],
  ['mr', 'मराठी'],
  ['bn', 'বাংলা'],
  ['gu', 'ગુજરાતી'],
] as const;

/** The transactional switches, which consent rules treat differently from promotions. */
export const WHATSAPP_EVENTS: { key: keyof WhatsAppRow; label: string }[] = [
  { key: 'send_order_confirmation', label: 'Order confirmed' },
  { key: 'send_prep_updates', label: 'Being prepared' },
  { key: 'send_bill_notification', label: 'Bill ready' },
  { key: 'send_payment_receipt', label: 'Payment received' },
  { key: 'send_cancellation', label: 'Something was cancelled' },
  { key: 'send_refund_confirmation', label: 'Refund sent' },
  { key: 'send_thank_you', label: 'Thank you, after the meal' },
  { key: 'send_review_request', label: 'Review request' },
];

/**
 * The connection as staff may see it. This comes from v_whatsapp_status,
 * not from whatsapp_connections: the table is revoked from `authenticated`
 * because it holds credentials, and the view omits the ciphertext columns.
 * has_token is how the screen knows a credential is stored without ever
 * being near one.
 */
export type WhatsAppConnectionRow = {
  id: string;
  branch_id: string | null;
  display_phone_number: string | null;
  business_name: string | null;
  connection_status: string;
  last_verified_at: string | null;
  last_error_code: string | null;
  has_token: boolean;
  failed_last_24h: number;
};
