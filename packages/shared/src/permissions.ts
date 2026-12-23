/**
 * Permission keys, mirroring the `permissions` table.
 *
 * The UI uses these to hide what a person cannot do. They are a courtesy,
 * not a control: every one of them is checked again by app.staff_can() inside
 * the database before anything happens. Adding a key here grants nothing.
 */
export const PERMISSIONS = [
  'menu.manage', 'menu.toggle_availability', 'menu.change_price',
  'table.manage', 'table.reserve', 'table.transfer', 'table.merge', 'table.assign_waiter',
  'order.view_all', 'order.update_kitchen', 'order.mark_served', 'order.cancel_item',
  'order.cancel_after_prep', 'order.modify',
  'bill.generate', 'bill.override_eligibility', 'bill.reopen', 'bill.void', 'bill.split',
  'bill.discount', 'bill.complimentary',
  'payment.verify_upi', 'payment.collect_cash', 'payment.refund', 'payment.resolve_dispute',
  'staff.manage', 'staff.manage_duty', 'staff.view_performance',
  'ops.pause_ordering', 'ops.announce', 'ops.resolve_complaints', 'ops.manage_shift',
  'ops.daily_closing',
  'config.branding', 'config.payments', 'config.printers', 'config.voice', 'config.whatsapp',
  'config.geofence', 'config.integrations',
  'reports.view', 'reports.financial', 'inventory.manage', 'expense.manage',
  'crm.view', 'crm.export', 'marketing.send',
  'approval.request', 'approval.decide',
] as const;

export type Permission = (typeof PERMISSIONS)[number];

export type StaffRole = 'owner' | 'manager' | 'cashier' | 'kitchen' | 'waiter';

/** Where each role lands after signing in. */
export const ROLE_HOME: Record<StaffRole, string> = {
  owner: '/owner',
  manager: '/manager',
  cashier: '/cashier',
  kitchen: '/kitchen',
  waiter: '/waiter',
};

export const FEATURE_FLAGS = [
  'qr_ordering', 'kitchen_display', 'waiter_dashboard', 'billing', 'upi_payments',
  'cash_payments', 'custom_qr_branding', 'menu_themes', 'white_label',
  'voice_notifications', 'reservations', 'table_merge_split', 'manager_dashboard',
  'thermal_printing', 'universal_printing', 'whatsapp_automation', 'whatsapp_marketing',
  'google_reviews', 'external_pos', 'crm', 'loyalty', 'advanced_analytics', 'inventory',
  'expense_tracking', 'multi_branch', 'android_app',
] as const;

export type FeatureFlag = (typeof FEATURE_FLAGS)[number];
