-- =====================================================================
-- 0004_staff.sql
-- Staff accounts, role-based permissions with per-person overrides, duty
-- management, attendance and the identity helpers every RLS policy builds on.
-- Modules: 11, 39, 42, 46, 47, 48, 69
-- =====================================================================

-- ---------------------------------------------------------------------
-- Permission catalogue. A row per privileged action. Policies and RPCs
-- reference these keys; nothing in the codebase checks a role directly,
-- because module 38 requires every manager right to be individually
-- configurable by the owner.
-- ---------------------------------------------------------------------
create table permissions (
  key           text primary key check (key ~ '^[a-z][a-z0-9_.]{2,63}$'),
  label         text not null,
  category      text not null,
  -- Actions that can move money or erase evidence. Surfaced separately in
  -- the owner's permission editor so they are never granted by accident.
  is_sensitive  boolean not null default false,
  created_at    timestamptz not null default now()
);

insert into permissions (key, label, category, is_sensitive) values
  -- menu
  ('menu.manage',              'Create and edit menu',                 'menu',       false),
  ('menu.toggle_availability',  'Mark items available / sold out',      'menu',       false),
  ('menu.change_price',         'Change menu prices',                   'menu',       true),
  -- tables
  ('table.manage',              'Configure tables and QR codes',        'tables',     false),
  ('table.reserve',             'Create and manage reservations',      'tables',     false),
  ('table.transfer',            'Transfer a session to another table',  'tables',     false),
  ('table.merge',               'Merge and unmerge tables',            'tables',     false),
  ('table.assign_waiter',       'Assign waiters to tables',            'tables',     false),
  -- orders
  ('order.view_all',            'View all orders in the branch',       'orders',     false),
  ('order.update_kitchen',      'Update kitchen preparation status',   'orders',     false),
  ('order.mark_served',         'Mark items as served',                'orders',     false),
  ('order.cancel_item',         'Cancel order items',                  'orders',     true),
  ('order.cancel_after_prep',   'Cancel items after preparation began', 'orders',     true),
  ('order.modify',              'Modify quantities and replace dishes', 'orders',     true),
  -- billing
  ('bill.generate',             'Generate invoices',                   'billing',    false),
  ('bill.override_eligibility', 'Bill before all items are served',    'billing',    true),
  ('bill.reopen',               'Reopen an issued bill',               'billing',    true),
  ('bill.void',                 'Void an unpaid bill',                 'billing',    true),
  ('bill.split',                'Split bills and take part payments',  'billing',    false),
  ('bill.discount',             'Apply discounts',                     'billing',    true),
  ('bill.complimentary',        'Mark items complimentary',            'billing',    true),
  -- payments
  ('payment.verify_upi',        'Verify UPI credits',                  'payments',   true),
  ('payment.collect_cash',      'Collect and confirm cash',            'payments',   false),
  ('payment.refund',            'Approve refunds',                     'payments',   true),
  ('payment.resolve_dispute',   'Resolve payment disputes',            'payments',   true),
  -- staff
  ('staff.manage',              'Create and edit staff accounts',      'staff',      true),
  ('staff.manage_duty',         'Supervise duty changes and handovers', 'staff',      false),
  ('staff.view_performance',    'View staff performance reports',      'staff',      false),
  -- operations
  ('ops.pause_ordering',        'Pause new orders',                    'operations', false),
  ('ops.announce',              'Publish customer announcements',      'operations', false),
  ('ops.resolve_complaints',    'Handle complaints and service recovery','operations',false),
  ('ops.manage_shift',          'Open and close shifts',               'operations', false),
  ('ops.daily_closing',         'Perform end-of-day closing',          'operations', true),
  -- configuration
  ('config.branding',           'Edit branding and themes',            'config',     false),
  ('config.payments',           'Configure UPI and payment methods',    'config',     true),
  ('config.printers',           'Configure printers',                  'config',     false),
  ('config.voice',              'Configure voice notifications',        'config',     false),
  ('config.whatsapp',           'Configure WhatsApp integration',      'config',     true),
  ('config.geofence',           'Configure location and radius',       'config',     true),
  ('config.integrations',       'Configure external POS integrations',  'config',     true),
  -- insights
  ('reports.view',              'View business reports',               'insights',   false),
  ('reports.financial',         'View financial and profit reports',   'insights',   true),
  ('inventory.manage',          'Manage inventory and suppliers',       'insights',   false),
  ('expense.manage',            'Record expenses',                     'insights',   true),
  ('crm.view',                  'View customer records',               'growth',     false),
  ('crm.export',                'Export customer data',                'growth',     true),
  ('marketing.send',            'Send promotional campaigns',          'growth',     true),
  -- approvals
  ('approval.request',          'Raise an approval request',           'approvals',  false),
  ('approval.decide',           'Approve or reject requests',          'approvals',  true);

-- Defaults per role. The owner always holds every permission implicitly
-- (see app.staff_can), so 'owner' is intentionally absent from this table.
create table role_default_permissions (
  role            app.staff_role not null,
  permission_key  text not null references permissions(key) on delete cascade,
  primary key (role, permission_key)
);

insert into role_default_permissions (role, permission_key)
select 'manager'::app.staff_role, key from permissions
where key in (
  'menu.toggle_availability','table.manage','table.reserve','table.transfer','table.merge',
  'table.assign_waiter','order.view_all','order.cancel_item','order.cancel_after_prep',
  'order.modify','bill.generate','bill.reopen','bill.void','bill.split','bill.discount',
  'bill.complimentary','payment.verify_upi','payment.collect_cash','payment.refund',
  'payment.resolve_dispute','staff.manage_duty','staff.view_performance','ops.pause_ordering',
  'ops.announce','ops.resolve_complaints','ops.manage_shift','reports.view','approval.request',
  'order.mark_served'
)
union all
select 'cashier'::app.staff_role, key from permissions
where key in (
  'order.view_all','bill.generate','bill.split','payment.verify_upi','payment.collect_cash',
  'ops.manage_shift','reports.view','approval.request'
)
union all
select 'kitchen'::app.staff_role, key from permissions
where key in (
  'order.update_kitchen','menu.toggle_availability'
)
union all
select 'waiter'::app.staff_role, key from permissions
where key in (
  -- Deliberately NOT table.assign_waiter: holding it would let any waiter
  -- act on another waiter's service requests, which module 13 forbids.
  -- Claiming an unassigned table by serving first is automatic and needs no
  -- permission; reassigning tables is a manager right.
  'order.mark_served','payment.collect_cash'
);

-- ---------------------------------------------------------------------
-- Staff accounts (module 46).
-- ---------------------------------------------------------------------
create table staff (
  id                      uuid primary key default gen_random_uuid(),
  restaurant_id           uuid not null references restaurants(id) on delete cascade,
  -- NULL branch_id = this person operates across every branch of the
  -- restaurant. Owners normally have NULL; waiters never do.
  branch_id               uuid references branches(id) on delete cascade,
  auth_user_id            uuid unique references auth.users(id) on delete set null,

  role                    app.staff_role not null,
  full_name               text not null,
  display_name            text,
  phone                   text,
  email                   text,
  employee_code           text,
  avatar_url              text,
  locale                  text not null default 'en',

  is_active               boolean not null default true,
  deactivated_at          timestamptz,

  -- Duty state (module 11). Denormalised onto the row because every waiter
  -- lookup in the assignment path reads it; the authoritative history lives
  -- in staff_duty_sessions.
  is_on_duty              boolean not null default false,
  duty_started_at         timestamptz,
  current_duty_session_id uuid,

  -- Authority ceilings (modules 39, 42, 47). NULL = not permitted at all;
  -- a value of 0 is meaningless and rejected.
  max_discount_bp         integer check (max_discount_bp between 1 and 10000),
  max_discount_paise      bigint  check (max_discount_paise > 0),
  max_complimentary_paise bigint  check (max_complimentary_paise > 0),
  max_refund_paise        bigint  check (max_refund_paise > 0),

  -- Kitchen staff only: which stations this person works.
  station_ids             uuid[] not null default '{}',

  last_seen_at            timestamptz,
  created_by              uuid references staff(id),
  created_at              timestamptz not null default now(),
  updated_at              timestamptz not null default now(),

  unique (restaurant_id, employee_code),
  -- A waiter or cashier without a branch could be handed a table in an
  -- outlet they are not standing in.
  constraint staff_branch_required_for_floor_roles check (
    branch_id is not null or role in ('owner','manager')
  )
);
select app.attach_updated_at('staff');

create index staff_restaurant_idx on staff (restaurant_id) where is_active;
create index staff_branch_role_idx on staff (branch_id, role) where is_active;
create index staff_on_duty_idx on staff (branch_id, role) where is_active and is_on_duty;

-- Deferred FKs from 0002 now that staff exists.
alter table branches
  add constraint branches_paused_by_fkey
  foreign key (ordering_paused_by) references staff(id) on delete set null;
alter table upi_configs
  add constraint upi_configs_created_by_fkey
  foreign key (created_by) references staff(id) on delete set null;

-- Per-person grants and denials layered over the role defaults (module 46).
create table staff_permission_overrides (
  staff_id        uuid not null references staff(id) on delete cascade,
  permission_key  text not null references permissions(key) on delete cascade,
  is_granted      boolean not null,
  granted_by      uuid references staff(id),
  reason          text,
  created_at      timestamptz not null default now(),
  primary key (staff_id, permission_key)
);

-- ---------------------------------------------------------------------
-- Duty sessions and attendance (modules 11, 48)
-- ---------------------------------------------------------------------
create table staff_duty_sessions (
  id                  uuid primary key default gen_random_uuid(),
  restaurant_id       uuid not null references restaurants(id) on delete cascade,
  branch_id           uuid not null references branches(id) on delete cascade,
  staff_id            uuid not null references staff(id) on delete cascade,

  started_at          timestamptz not null default now(),
  ended_at            timestamptz,
  -- Generated so "hours worked" reports can never disagree with the clock.
  duration_minutes    integer generated always as (
                        case when ended_at is null then null
                             else greatest(0, (extract(epoch from (ended_at - started_at)) / 60)::integer)
                        end
                      ) stored,

  ended_by            uuid references staff(id),
  end_reason          text check (end_reason is null or end_reason in
                        ('self','manager_ended','shift_closed','auto_timeout','handover')),
  -- Set when the person went off duty while still holding live tables.
  handover_to_staff_id uuid references staff(id),
  handover_notes      text,

  opening_note        text,
  created_at          timestamptz not null default now(),

  constraint duty_sessions_ordered check (ended_at is null or ended_at >= started_at)
);

create index duty_sessions_staff_idx on staff_duty_sessions (staff_id, started_at desc);
-- A person cannot be on duty twice at once.
create unique index duty_sessions_one_open_idx
  on staff_duty_sessions (staff_id) where ended_at is null;

alter table staff
  add constraint staff_current_duty_fkey
  foreign key (current_duty_session_id) references staff_duty_sessions(id) on delete set null;

-- ---------------------------------------------------------------------
-- Identity helpers. Every RLS policy in 0020 is written in terms of these.
--
-- SECURITY DEFINER is essential: these read `staff`, and `staff` itself has
-- RLS. Without DEFINER the policy on `staff` would recurse into itself.
-- ---------------------------------------------------------------------

create or replace function app.is_platform_admin()
returns boolean
language sql
stable
security definer
set search_path = public, app
as $$
  select exists (
    select 1 from platform_admins
    where auth_user_id = auth.uid() and is_active
  );
$$;

-- The caller's staff row, or no rows for customers and platform admins.
create or replace function app.current_staff()
returns table (
  staff_id      uuid,
  restaurant_id uuid,
  branch_id     uuid,
  role          app.staff_role,
  is_on_duty    boolean
)
language sql
stable
security definer
set search_path = public, app
as $$
  select s.id, s.restaurant_id, s.branch_id, s.role, s.is_on_duty
  from staff s
  where s.auth_user_id = auth.uid()
    and s.is_active
  limit 1;
$$;

create or replace function app.current_staff_id()
returns uuid
language sql stable security definer set search_path = public, app
as $$ select staff_id from app.current_staff(); $$;

create or replace function app.current_restaurant_id()
returns uuid
language sql stable security definer set search_path = public, app
as $$ select restaurant_id from app.current_staff(); $$;

-- NULL means "all branches of my restaurant" (owners, roaming managers).
create or replace function app.current_branch_id()
returns uuid
language sql stable security definer set search_path = public, app
as $$ select branch_id from app.current_staff(); $$;

create or replace function app.current_staff_role()
returns app.staff_role
language sql stable security definer set search_path = public, app
as $$ select role from app.current_staff(); $$;

-- Does the caller operate in this branch?
create or replace function app.staff_in_branch(p_branch_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public, app
as $$
  select exists (
    select 1
    from app.current_staff() cs
    join branches b on b.id = p_branch_id
    where b.restaurant_id = cs.restaurant_id
      and (cs.branch_id is null or cs.branch_id = p_branch_id)
  );
$$;

-- THE permission check. Owners hold everything; everyone else is role
-- defaults plus explicit grants, minus explicit denials.
create or replace function app.staff_can(p_permission_key text)
returns boolean
language plpgsql
stable
security definer
set search_path = public, app
as $$
declare
  cs       record;
  v_over   boolean;
begin
  select * into cs from app.current_staff();
  if cs.staff_id is null then
    return false;
  end if;

  if cs.role = 'owner' then
    return true;
  end if;

  select is_granted into v_over
  from staff_permission_overrides
  where staff_id = cs.staff_id and permission_key = p_permission_key;

  if v_over is not null then
    return v_over;
  end if;

  return exists (
    select 1 from role_default_permissions
    where role = cs.role and permission_key = p_permission_key
  );
end;
$$;

-- Convenience for policies that need both tenancy and capability.
create or replace function app.staff_can_in_branch(p_permission_key text, p_branch_id uuid)
returns boolean
language sql stable security definer set search_path = public, app
as $$ select app.staff_can(p_permission_key) and app.staff_in_branch(p_branch_id); $$;

-- ---------------------------------------------------------------------
-- Owner approval workflow (module 47)
-- ---------------------------------------------------------------------
create table approval_requests (
  id                  uuid primary key default gen_random_uuid(),
  restaurant_id       uuid not null references restaurants(id) on delete cascade,
  branch_id           uuid not null references branches(id) on delete cascade,

  -- What is being asked for. Free-form enough to cover every module 47 case
  -- without a migration per new approval type.
  request_type        text not null check (request_type in (
                        'discount_over_limit','refund_over_limit','paid_invoice_correction',
                        'complimentary_over_limit','cash_discrepancy','menu_price_change',
                        'bill_void','order_cancel_after_prep','other')),
  status              app.approval_status not null default 'pending',

  requested_by        uuid not null references staff(id),
  requested_at        timestamptz not null default now(),
  reason              text not null,

  -- The thing the request is about, so the owner sees real context.
  subject_table       text,
  subject_id          uuid,
  amount_paise        bigint,
  current_value       jsonb,
  proposed_value      jsonb,

  decided_by          uuid references staff(id),
  decided_at          timestamptz,
  decision_reason     text,
  expires_at          timestamptz not null default (now() + interval '24 hours'),

  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),

  constraint approval_decision_complete check (
    (status = 'pending'  and decided_by is null and decided_at is null) or
    (status = 'expired') or
    (status in ('approved','rejected') and decided_by is not null and decided_at is not null)
  )
);
select app.attach_updated_at('approval_requests');

create index approval_requests_pending_idx
  on approval_requests (restaurant_id, requested_at desc) where status = 'pending';
create index approval_requests_subject_idx
  on approval_requests (subject_table, subject_id);
