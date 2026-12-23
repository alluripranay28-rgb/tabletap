import type { Permission, StaffRole } from '@tabletap/shared';

export type DirectoryRow = {
  staff_id: string;
  branch_id: string | null;
  branch_name: string | null;
  full_name: string;
  role: StaffRole;
  phone: string | null;
  email: string | null;
  employee_code: string | null;
  is_active: boolean;
  is_on_duty: boolean;
  duty_started_at: string | null;
  last_seen_at: string | null;
  can_sign_in: boolean;
  max_discount_bp: number | null;
  max_discount_paise: number | null;
  max_complimentary_paise: number | null;
  max_refund_paise: number | null;
  live_tables: number;
  permissions: Permission[];
  overrides: Record<string, boolean>;
};

export type PermissionRow = {
  key: string;
  label: string;
  category: string;
  is_sensitive: boolean;
};
