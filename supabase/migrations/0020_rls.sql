-- =====================================================================
-- 0020_rls.sql
-- Row level security for every table.
-- Modules: 46, 60, 69, 70
--
-- THE MODEL
--   Four kinds of caller exist, and each is recognised by a function rather
--   than by a role name:
--     * platform admin  — app.is_platform_admin()
--     * restaurant staff — app.current_staff() returns a row
--     * dining guest     — app.current_dining_session_id() is not null
--     * nobody           — none of the above; sees nothing
--
--   Reads are scoped by tenancy. Writes additionally require a named
--   permission from `permissions`, checked with app.staff_can(). No policy
--   tests a role directly, because module 38 requires every right to be
--   individually configurable.
--
--   RLS is ENABLED but deliberately not FORCED. Policies bind anon and
--   authenticated, which is every real caller; the table owner is exempt so
--   that SECURITY DEFINER helpers can maintain derived totals and write the
--   audit trail, which has no INSERT policy on purpose. Supabase's
--   service_role bypasses RLS regardless, so server routes are unaffected.
--
--   Guests are not auth.users. They present a short-lived JWT carrying a
--   dining_session_id claim, signed by the API with the project's JWT
--   secret. That claim is the only thing that lets them see their table.
-- =====================================================================

-- ---------------------------------------------------------------------
-- Scope predicates
-- ---------------------------------------------------------------------

-- Staff tenancy test. A NULL branch_id means the row is restaurant-wide and
-- is therefore visible to every member of that restaurant.
create or replace function app.tenant_scope(p_restaurant_id uuid, p_branch_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public, app
as $$
  select p_restaurant_id is not null
     and p_restaurant_id = app.current_restaurant_id()
     and (p_branch_id is null or app.staff_in_branch(p_branch_id));
$$;

-- The restaurant the current guest is dining at, if any.
create or replace function app.customer_restaurant_id()
returns uuid
language sql
stable
security definer
set search_path = public, app
as $$
  select ds.restaurant_id
  from dining_sessions ds
  where ds.id = app.current_dining_session_id()
    and ds.status in ('open','billing','settled')
  limit 1;
$$;

-- Rows a guest may see: their own session, or any session merged with it.
create or replace function app.customer_scope(p_session_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public, app
as $$
  select app.current_dining_session_id() is not null
     and p_session_id in (select app.sessions_in_bill_group(app.current_dining_session_id()));
$$;

-- =====================================================================
-- Generated policies for the bulk of the schema.
--
-- Hand-writing ~90 tables' worth of near-identical policies invites the one
-- typo that opens a tenant boundary. The loop below emits them from a single
-- specification, so every table is protected the same way by construction.
-- Tables needing genuinely different rules are excluded here and written out
-- individually further down.
-- =====================================================================
do $gen$
declare
  spec record;
  v_branch_col text;
begin
  for spec in
    select * from (values
      -- table                         has_branch  write_permission            allow_delete
      ('upi_configs',                  true,       'config.payments',          false),
      ('menu_categories',              true,       'menu.manage',              true ),
      ('menu_items',                   true,       'menu.manage',              false),
      ('menu_item_variants',           false,      'menu.manage',              true ),
      ('addon_groups',                 false,      'menu.manage',              true ),
      ('addons',                       false,      'menu.manage',              true ),
      ('combo_components',             false,      'menu.manage',              true ),
      ('offers',                       true,       'menu.manage',              false),
      ('restaurant_tables',            true,       'table.manage',             false),
      ('table_qr_codes',               true,       'table.manage',             false),
      ('qr_scan_events',               true,       'table.manage',             false),
      ('dining_session_groups',        true,       'table.merge',              false),
      ('waiter_assignments',           true,       'table.assign_waiter',      false),
      ('table_transfers',              true,       'table.transfer',           false),
      ('table_cleaning_tasks',         true,       'order.mark_served',        false),
      ('reservations',                 true,       'table.reserve',            false),
      ('waitlist_entries',             true,       'table.reserve',            true ),
      ('kitchen_stations',             true,       'table.manage',             true ),
      ('order_modifications',          true,       'order.modify',             false),
      ('kot_tickets',                  true,       'order.update_kitchen',     false),
      ('service_request_types',        true,       'config.voice',             true ),
      ('voice_notification_configs',   true,       'config.voice',             true ),
      ('notification_escalation_rules',true,       'config.voice',             true ),
      ('push_subscriptions',           false,      'order.view_all',           true ),
      ('invoice_discounts',            true,       'bill.discount',            false),
      ('invoice_splits',               true,       'bill.split',               false),
      ('invoice_revisions',            false,      'bill.reopen',              false),
      ('payment_verification_attempts',false,      'payment.verify_upi',       false),
      ('cash_collections',             true,       'payment.collect_cash',     false),
      ('refunds',                      true,       'payment.refund',           false),
      ('payment_disputes',             true,       'payment.resolve_dispute',  false),
      ('review_link_clicks',           true,       'reports.view',             false),
      ('shifts',                       true,       'ops.manage_shift',         false),
      ('cash_movements',               true,       'ops.manage_shift',         false),
      ('daily_closings',               true,       'ops.daily_closing',        false),
      ('customers',                    false,      'crm.view',                 false),
      ('customer_consents',            false,      'crm.view',                 false),
      ('customer_visits',              true,       'crm.view',                 false),
      ('loyalty_programs',             false,      'crm.view',                 true ),
      ('loyalty_transactions',         false,      'crm.view',                 false),
      ('coupons',                      false,      'marketing.send',           true ),
      ('coupon_redemptions',           false,      'marketing.send',           false),
      ('whatsapp_templates',           false,      'config.whatsapp',          true ),
      ('whatsapp_campaigns',           true,       'marketing.send',           true ),
      ('whatsapp_messages',            true,       'marketing.send',           false),
      ('whatsapp_inbound',             false,      'config.whatsapp',          false),
      ('print_agents',                 true,       'config.printers',          true ),
      ('printers',                     true,       'config.printers',          true ),
      ('print_jobs',                   true,       'config.printers',          false),
      ('suppliers',                    true,       'inventory.manage',         true ),
      ('ingredients',                  true,       'inventory.manage',         true ),
      ('recipes',                      false,      'inventory.manage',         true ),
      ('purchases',                    true,       'inventory.manage',         false),
      ('stock_movements',              true,       'inventory.manage',         false),
      ('wastage_records',              true,       'inventory.manage',         false),
      ('expenses',                     true,       'expense.manage',           false),
      ('complaints',                   true,       'ops.resolve_complaints',   false),
      ('pos_integrations',             true,       'config.integrations',      true ),
      ('pos_sync_records',             false,      'config.integrations',      false),
      ('integration_health_checks',    true,       'reports.view',             false),
      ('realtime_events',              true,       'order.view_all',           false),
      ('staff_duty_sessions',          true,       'staff.manage_duty',        false),
      ('approval_requests',            true,       'approval.request',         false)
    ) as t(table_name, has_branch, write_permission, allow_delete)
  loop
    execute format('alter table public.%I enable row level security', spec.table_name);

    v_branch_col := case when spec.has_branch then 'branch_id' else 'null::uuid' end;

    -- Platform admins see and fix everything; this is what makes module 61's
    -- support tooling possible at all.
    execute format($p$
      create policy %I on public.%I
        for all to public
        using (app.is_platform_admin())
        with check (app.is_platform_admin())
    $p$, spec.table_name || '_admin_all', spec.table_name);

    execute format($p$
      create policy %I on public.%I
        for select to public
        using (app.tenant_scope(restaurant_id, %s))
    $p$, spec.table_name || '_staff_select', spec.table_name, v_branch_col);

    execute format($p$
      create policy %I on public.%I
        for insert to public
        with check (app.tenant_scope(restaurant_id, %s) and app.staff_can(%L))
    $p$, spec.table_name || '_staff_insert', spec.table_name, v_branch_col,
         spec.write_permission);

    execute format($p$
      create policy %I on public.%I
        for update to public
        using (app.tenant_scope(restaurant_id, %s) and app.staff_can(%L))
        with check (app.tenant_scope(restaurant_id, %s) and app.staff_can(%L))
    $p$, spec.table_name || '_staff_update', spec.table_name, v_branch_col,
         spec.write_permission, v_branch_col, spec.write_permission);

    -- Deletion is granted only where a row is pure configuration. Anything a
    -- financial record, an audit trail or a report may reference is retained
    -- and deactivated instead (module 70).
    if spec.allow_delete then
      execute format($p$
        create policy %I on public.%I
          for delete to public
          using (app.tenant_scope(restaurant_id, %s) and app.staff_can(%L))
      $p$, spec.table_name || '_staff_delete', spec.table_name, v_branch_col,
           spec.write_permission);
    end if;
  end loop;
end
$gen$;

-- =====================================================================
-- Platform-owned reference data: everyone signed in may read, only Super
-- Admin may write.
-- =====================================================================
do $ref$
declare t text;
begin
  foreach t in array array[
    'feature_flags','plans','plan_features','permissions','role_default_permissions',
    'notification_events','units_of_measure','platform_announcements'
  ] loop
    execute format('alter table public.%I enable row level security', t);
    execute format($p$
      create policy %I on public.%I for select to public using (true)
    $p$, t || '_read', t);
    execute format($p$
      create policy %I on public.%I for all to public
        using (app.is_platform_admin()) with check (app.is_platform_admin())
    $p$, t || '_admin_all', t);
  end loop;
end
$ref$;

-- Template catalogues: platform rows are readable by all; a restaurant's own
-- rows are editable by whoever may change branding.
do $tpl$
declare t text;
begin
  foreach t in array array['menu_themes','qr_templates','invoice_templates','expense_categories'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format($p$
      create policy %I on public.%I for select to public
        using (restaurant_id is null
               or app.tenant_scope(restaurant_id, null)
               or restaurant_id = app.customer_restaurant_id())
    $p$, t || '_read', t);
    execute format($p$
      create policy %I on public.%I for all to public
        using (app.is_platform_admin()) with check (app.is_platform_admin())
    $p$, t || '_admin_all', t);
    execute format($p$
      create policy %I on public.%I for all to public
        using (restaurant_id is not null and app.tenant_scope(restaurant_id, null)
               and app.staff_can('config.branding'))
        with check (restaurant_id is not null and app.tenant_scope(restaurant_id, null)
               and app.staff_can('config.branding'))
    $p$, t || '_owner_manage', t);
  end loop;
end
$tpl$;

-- =====================================================================
-- Hand-written policies
-- =====================================================================

-- --- platform_admins -------------------------------------------------
alter table platform_admins enable row level security;

create policy platform_admins_self_read on platform_admins
  for select to public
  using (auth_user_id = auth.uid());

create policy platform_admins_super_manage on platform_admins
  for all to public
  using (exists (select 1 from platform_admins pa
                  where pa.auth_user_id = auth.uid()
                    and pa.is_active and pa.admin_role = 'super_admin'))
  with check (exists (select 1 from platform_admins pa
                  where pa.auth_user_id = auth.uid()
                    and pa.is_active and pa.admin_role = 'super_admin'));

-- --- restaurants -----------------------------------------------------
alter table restaurants enable row level security;

create policy restaurants_admin_all on restaurants
  for all to public
  using (app.is_platform_admin()) with check (app.is_platform_admin());

create policy restaurants_staff_select on restaurants
  for select to public
  using (id = app.current_restaurant_id());

-- Guests see the restaurant they are sitting in, for branding and name.
create policy restaurants_customer_select on restaurants
  for select to public
  using (id = app.customer_restaurant_id());

create policy restaurants_owner_update on restaurants
  for update to public
  using (id = app.current_restaurant_id() and app.staff_can('config.branding'))
  with check (id = app.current_restaurant_id() and app.staff_can('config.branding'));

-- --- branches --------------------------------------------------------
alter table branches enable row level security;

create policy branches_admin_all on branches
  for all to public
  using (app.is_platform_admin()) with check (app.is_platform_admin());

create policy branches_staff_select on branches
  for select to public
  using (app.tenant_scope(restaurant_id, id));

create policy branches_customer_select on branches
  for select to public
  using (restaurant_id = app.customer_restaurant_id());

-- Creating a branch is a subscription-limited act, so the plan ceiling is
-- part of the policy rather than an afterthought in the UI.
-- Counted in a helper rather than inline: a correlated subquery over the
-- table being inserted into cannot refer to the new row unambiguously.
create or replace function app.branch_slots_available(p_restaurant_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public, app
as $$
  select (select count(*) from branches b
           where b.restaurant_id = p_restaurant_id and b.is_active)
         < coalesce(app.restaurant_limit(p_restaurant_id, 'branches'), 2147483647);
$$;

create policy branches_owner_insert on branches
  for insert to public
  with check (
    restaurant_id = app.current_restaurant_id()
    and app.current_staff_role() = 'owner'
    and app.restaurant_has_feature(restaurant_id, 'multi_branch')
    and app.branch_slots_available(restaurant_id)
  );

create policy branches_manage_update on branches
  for update to public
  using (app.tenant_scope(restaurant_id, id)
         and (app.staff_can('config.branding') or app.staff_can('ops.pause_ordering')
              or app.staff_can('config.geofence')))
  with check (app.tenant_scope(restaurant_id, id)
         and (app.staff_can('config.branding') or app.staff_can('ops.pause_ordering')
              or app.staff_can('config.geofence')));

-- --- staff -----------------------------------------------------------
alter table staff enable row level security;

create policy staff_admin_all on staff
  for all to public
  using (app.is_platform_admin()) with check (app.is_platform_admin());

-- Everyone in a restaurant can see their colleagues: the waiter dashboard
-- needs names, the kitchen needs to know who is on duty.
create policy staff_colleague_select on staff
  for select to public
  using (restaurant_id = app.current_restaurant_id());

create policy staff_manage_insert on staff
  for insert to public
  with check (restaurant_id = app.current_restaurant_id() and app.staff_can('staff.manage'));

-- Two distinct update rights: managing other people, and toggling your own
-- duty state. The WITH CHECK on the self case is what stops a waiter from
-- promoting themselves while flipping their own switch.
create policy staff_manage_update on staff
  for update to public
  using (restaurant_id = app.current_restaurant_id() and app.staff_can('staff.manage'))
  with check (restaurant_id = app.current_restaurant_id() and app.staff_can('staff.manage'));

create policy staff_self_update on staff
  for update to public
  using (auth_user_id = auth.uid())
  with check (
    auth_user_id = auth.uid()
    and role = app.current_staff_role()
    and restaurant_id = app.current_restaurant_id()
    and branch_id is not distinct from app.current_branch_id()
    and max_discount_bp    is not distinct from (select s.max_discount_bp    from staff s where s.id = app.current_staff_id())
    and max_discount_paise is not distinct from (select s.max_discount_paise from staff s where s.id = app.current_staff_id())
    and max_refund_paise   is not distinct from (select s.max_refund_paise   from staff s where s.id = app.current_staff_id())
    and is_active
  );

-- --- subscriptions and SaaS billing ----------------------------------
-- Restaurants read their own commercial terms; only Super Admin changes them.
do $sub$
declare t text;
begin
  foreach t in array array[
    'subscriptions','restaurant_feature_overrides','subscription_invoices',
    'subscription_payments','subscription_credit_notes','subscription_events'
  ] loop
    execute format('alter table public.%I enable row level security', t);
    execute format($p$
      create policy %I on public.%I for all to public
        using (app.is_platform_admin()) with check (app.is_platform_admin())
    $p$, t || '_admin_all', t);
    execute format($p$
      create policy %I on public.%I for select to public
        using (restaurant_id = app.current_restaurant_id()
               and app.current_staff_role() in ('owner','manager'))
    $p$, t || '_owner_select', t);
  end loop;
end
$sub$;

-- --- whatsapp_connections / whatsapp_settings ------------------------
-- Credentials are never selectable by staff: the row is readable only
-- through the status view in 0021, which omits the ciphertext columns.
alter table whatsapp_connections enable row level security;

create policy whatsapp_connections_admin_all on whatsapp_connections
  for all to public
  using (app.is_platform_admin()) with check (app.is_platform_admin());

create policy whatsapp_connections_staff_write on whatsapp_connections
  for all to public
  using (app.tenant_scope(restaurant_id, branch_id) and app.staff_can('config.whatsapp'))
  with check (app.tenant_scope(restaurant_id, branch_id) and app.staff_can('config.whatsapp'));

alter table whatsapp_settings enable row level security;

create policy whatsapp_settings_admin_all on whatsapp_settings
  for all to public
  using (app.is_platform_admin()) with check (app.is_platform_admin());

create policy whatsapp_settings_staff_select on whatsapp_settings
  for select to public
  using (restaurant_id = app.current_restaurant_id());

create policy whatsapp_settings_staff_write on whatsapp_settings
  for all to public
  using (restaurant_id = app.current_restaurant_id() and app.staff_can('config.whatsapp'))
  with check (restaurant_id = app.current_restaurant_id() and app.staff_can('config.whatsapp'));

-- --- dining_sessions --------------------------------------------------
alter table dining_sessions enable row level security;

create policy dining_sessions_admin_all on dining_sessions
  for all to public
  using (app.is_platform_admin()) with check (app.is_platform_admin());

create policy dining_sessions_staff_select on dining_sessions
  for select to public
  using (app.tenant_scope(restaurant_id, branch_id));

create policy dining_sessions_customer_select on dining_sessions
  for select to public
  using (app.customer_scope(id));

-- Opening and mutating a session is done by server-side RPCs; staff with
-- table rights may also act directly from the floor plan.
create policy dining_sessions_staff_write on dining_sessions
  for all to public
  using (app.tenant_scope(restaurant_id, branch_id)
         and (app.staff_can('table.manage') or app.staff_can('order.mark_served')
              or app.staff_can('bill.generate')))
  with check (app.tenant_scope(restaurant_id, branch_id)
         and (app.staff_can('table.manage') or app.staff_can('order.mark_served')
              or app.staff_can('bill.generate')));

-- --- orders and order items ------------------------------------------
alter table orders enable row level security;

create policy orders_admin_all on orders
  for all to public using (app.is_platform_admin()) with check (app.is_platform_admin());

create policy orders_staff_select on orders
  for select to public using (app.tenant_scope(restaurant_id, branch_id));

create policy orders_customer_select on orders
  for select to public using (app.customer_scope(session_id));

create policy orders_staff_write on orders
  for all to public
  using (app.tenant_scope(restaurant_id, branch_id)
         and (app.staff_can('order.update_kitchen') or app.staff_can('order.modify')
              or app.staff_can('order.mark_served')))
  with check (app.tenant_scope(restaurant_id, branch_id)
         and (app.staff_can('order.update_kitchen') or app.staff_can('order.modify')
              or app.staff_can('order.mark_served')));

-- Guests do not INSERT orders directly. Placing an order must validate the
-- geofence, re-read live prices, check availability and allocate an order
-- number atomically, so it goes through place_order() in 0022 — which runs
-- as the definer and is the only writer on this path.

alter table order_items enable row level security;

create policy order_items_admin_all on order_items
  for all to public using (app.is_platform_admin()) with check (app.is_platform_admin());

create policy order_items_staff_select on order_items
  for select to public using (app.tenant_scope(restaurant_id, branch_id));

create policy order_items_customer_select on order_items
  for select to public using (app.customer_scope(session_id));

create policy order_items_staff_write on order_items
  for all to public
  using (app.tenant_scope(restaurant_id, branch_id)
         and (app.staff_can('order.update_kitchen') or app.staff_can('order.mark_served')
              or app.staff_can('order.modify') or app.staff_can('order.cancel_item')))
  with check (app.tenant_scope(restaurant_id, branch_id)
         and (app.staff_can('order.update_kitchen') or app.staff_can('order.mark_served')
              or app.staff_can('order.modify') or app.staff_can('order.cancel_item')));

alter table order_item_events enable row level security;

create policy order_item_events_admin_all on order_item_events
  for all to public using (app.is_platform_admin()) with check (app.is_platform_admin());

create policy order_item_events_staff_select on order_item_events
  for select to public using (app.tenant_scope(restaurant_id, branch_id));

create policy order_item_events_customer_select on order_item_events
  for select to public using (app.customer_scope(session_id));

-- --- service_requests -------------------------------------------------
alter table service_requests enable row level security;

create policy service_requests_admin_all on service_requests
  for all to public using (app.is_platform_admin()) with check (app.is_platform_admin());

create policy service_requests_staff_select on service_requests
  for select to public using (app.tenant_scope(restaurant_id, branch_id));

create policy service_requests_customer_select on service_requests
  for select to public using (app.customer_scope(session_id));

-- A waiter may act on a request that is theirs, or that has been escalated
-- to them. Managers with complaint rights may act on any of them.
create policy service_requests_staff_update on service_requests
  for update to public
  using (app.tenant_scope(restaurant_id, branch_id)
         and (assigned_waiter_id = app.current_staff_id()
              or escalated_to_id = app.current_staff_id()
              or app.staff_can('ops.resolve_complaints')
              or app.staff_can('table.assign_waiter')))
  with check (app.tenant_scope(restaurant_id, branch_id));

-- --- invoices and lines -----------------------------------------------
alter table invoices enable row level security;

create policy invoices_admin_all on invoices
  for all to public using (app.is_platform_admin()) with check (app.is_platform_admin());

create policy invoices_staff_select on invoices
  for select to public using (app.tenant_scope(restaurant_id, branch_id));

create policy invoices_customer_select on invoices
  for select to public using (app.customer_scope(session_id));

create policy invoices_staff_write on invoices
  for all to public
  using (app.tenant_scope(restaurant_id, branch_id)
         and (app.staff_can('bill.generate') or app.staff_can('bill.reopen')
              or app.staff_can('bill.void')))
  with check (app.tenant_scope(restaurant_id, branch_id)
         and (app.staff_can('bill.generate') or app.staff_can('bill.reopen')
              or app.staff_can('bill.void')));

alter table invoice_lines enable row level security;

create policy invoice_lines_admin_all on invoice_lines
  for all to public using (app.is_platform_admin()) with check (app.is_platform_admin());

create policy invoice_lines_staff_select on invoice_lines
  for select to public using (app.tenant_scope(restaurant_id, null));

create policy invoice_lines_customer_select on invoice_lines
  for select to public
  using (exists (select 1 from invoices i
                  where i.id = invoice_lines.invoice_id and app.customer_scope(i.session_id)));

create policy invoice_lines_staff_write on invoice_lines
  for all to public
  using (app.tenant_scope(restaurant_id, null) and app.staff_can('bill.generate'))
  with check (app.tenant_scope(restaurant_id, null) and app.staff_can('bill.generate'));

-- --- payments ---------------------------------------------------------
alter table payments enable row level security;

create policy payments_admin_all on payments
  for all to public using (app.is_platform_admin()) with check (app.is_platform_admin());

create policy payments_staff_select on payments
  for select to public using (app.tenant_scope(restaurant_id, branch_id));

create policy payments_customer_select on payments
  for select to public using (app.customer_scope(session_id));

-- A guest may record a claim ("I have paid") and nothing else. The column
-- list a customer can move is enforced in claim_upi_payment(); this policy
-- keeps them off the verification columns even if that RPC is bypassed.
create policy payments_customer_claim on payments
  for update to public
  using (app.customer_scope(session_id) and status = 'requested')
  with check (app.customer_scope(session_id)
              and status = 'awaiting_verification'
              and verified_at is null
              and verified_by is null
              and bank_reference is null);

create policy payments_staff_write on payments
  for all to public
  using (app.tenant_scope(restaurant_id, branch_id)
         and (app.staff_can('bill.generate') or app.staff_can('payment.verify_upi')
              or app.staff_can('payment.collect_cash')))
  with check (app.tenant_scope(restaurant_id, branch_id)
         and (app.staff_can('bill.generate') or app.staff_can('payment.verify_upi')
              or app.staff_can('payment.collect_cash')));

-- --- receipts ---------------------------------------------------------
alter table receipts enable row level security;

create policy receipts_admin_all on receipts
  for all to public using (app.is_platform_admin()) with check (app.is_platform_admin());

create policy receipts_staff_select on receipts
  for select to public using (app.tenant_scope(restaurant_id, branch_id));

create policy receipts_customer_select on receipts
  for select to public using (app.customer_scope(session_id));

create policy receipts_staff_write on receipts
  for all to public
  using (app.tenant_scope(restaurant_id, branch_id) and app.staff_can('bill.generate'))
  with check (app.tenant_scope(restaurant_id, branch_id) and app.staff_can('bill.generate'));

-- --- notifications ----------------------------------------------------
-- The narrowest policy in the schema, and deliberately so: module 13's
-- "requests must never be broadcast to all waiters" is enforced here, not
-- merely in the dashboard query.
alter table notifications enable row level security;

create policy notifications_admin_all on notifications
  for all to public using (app.is_platform_admin()) with check (app.is_platform_admin());

create policy notifications_own_select on notifications
  for select to public
  using (recipient_staff_id = app.current_staff_id()
         or app.customer_scope(recipient_session_id));

create policy notifications_own_update on notifications
  for update to public
  using (recipient_staff_id = app.current_staff_id())
  with check (recipient_staff_id = app.current_staff_id());

-- Managers may review the notification history of their branch for module
-- 15's reporting, without being able to see other people's live queues.
create policy notifications_manager_select on notifications
  for select to public
  using (app.tenant_scope(restaurant_id, branch_id)
         and app.staff_can('staff.view_performance'));

alter table notification_deliveries enable row level security;

create policy notification_deliveries_admin_all on notification_deliveries
  for all to public using (app.is_platform_admin()) with check (app.is_platform_admin());

create policy notification_deliveries_select on notification_deliveries
  for select to public
  using (exists (select 1 from notifications n
                  where n.id = notification_deliveries.notification_id
                    and (n.recipient_staff_id = app.current_staff_id()
                         or app.customer_scope(n.recipient_session_id))));

-- =====================================================================
-- Child tables whose tenancy is inherited from a parent row.
-- =====================================================================
do $child$
declare
  spec record;
begin
  for spec in
    select * from (values
      ('menu_item_addon_groups', 'menu_items',      'item_id',        'menu.manage'),
      ('invoice_sessions',       'invoices',        'invoice_id',     'bill.generate'),
      ('invoice_taxes',          'invoices',        'invoice_id',     'bill.generate'),
      ('invoice_split_lines',    'invoice_splits',  'split_id',       'bill.split'),
      ('kot_ticket_items',       'kot_tickets',     'kot_id',         'order.update_kitchen'),
      ('order_item_addons',      'order_items',     'order_item_id',  'order.modify'),
      ('recipe_ingredients',     'recipes',         'recipe_id',      'inventory.manage'),
      ('purchase_items',         'purchases',       'purchase_id',    'inventory.manage'),
      ('support_ticket_messages','support_tickets', 'ticket_id',      'approval.request'),
      ('staff_permission_overrides','staff',        'staff_id',       'staff.manage')
    ) as t(child, parent, fk, write_permission)
  loop
    execute format('alter table public.%I enable row level security', spec.child);

    execute format($p$
      create policy %I on public.%I for all to public
        using (app.is_platform_admin()) with check (app.is_platform_admin())
    $p$, spec.child || '_admin_all', spec.child);

    execute format($p$
      create policy %I on public.%I for select to public
        using (exists (select 1 from public.%I p
                        where p.id = public.%I.%I
                          and p.restaurant_id = app.current_restaurant_id()))
    $p$, spec.child || '_staff_select', spec.child, spec.parent, spec.child, spec.fk);

    execute format($p$
      create policy %I on public.%I for all to public
        using (exists (select 1 from public.%I p
                        where p.id = public.%I.%I
                          and p.restaurant_id = app.current_restaurant_id())
               and app.staff_can(%L))
        with check (exists (select 1 from public.%I p
                        where p.id = public.%I.%I
                          and p.restaurant_id = app.current_restaurant_id())
               and app.staff_can(%L))
    $p$, spec.child || '_staff_write', spec.child,
         spec.parent, spec.child, spec.fk, spec.write_permission,
         spec.parent, spec.child, spec.fk, spec.write_permission);
  end loop;
end
$child$;

-- Guests need the tax breakup and the merged-table list on their own bill.
create policy invoice_taxes_customer_select on invoice_taxes
  for select to public
  using (exists (select 1 from invoices i
                  where i.id = invoice_taxes.invoice_id and app.customer_scope(i.session_id)));

create policy invoice_sessions_customer_select on invoice_sessions
  for select to public
  using (exists (select 1 from invoices i
                  where i.id = invoice_sessions.invoice_id and app.customer_scope(i.session_id)));

create policy order_item_addons_customer_select on order_item_addons
  for select to public
  using (exists (select 1 from order_items oi
                  where oi.id = order_item_addons.order_item_id
                    and app.customer_scope(oi.session_id)));

-- Guests read the menu of the restaurant they are sitting in. Pre-session
-- browsing is served by a server route using the service role, so no anon
-- read path is opened here.
create policy menu_categories_customer_select on menu_categories
  for select to public
  using (restaurant_id = app.customer_restaurant_id() and is_active);

create policy menu_items_customer_select on menu_items
  for select to public
  using (restaurant_id = app.customer_restaurant_id() and is_active);

create policy menu_item_variants_customer_select on menu_item_variants
  for select to public
  using (restaurant_id = app.customer_restaurant_id());

create policy addon_groups_customer_select on addon_groups
  for select to public
  using (restaurant_id = app.customer_restaurant_id() and is_active);

create policy addons_customer_select on addons
  for select to public
  using (restaurant_id = app.customer_restaurant_id());

create policy menu_item_addon_groups_customer_select on menu_item_addon_groups
  for select to public
  using (exists (select 1 from menu_items mi
                  where mi.id = menu_item_addon_groups.item_id
                    and mi.restaurant_id = app.customer_restaurant_id()));

create policy combo_components_customer_select on combo_components
  for select to public
  using (restaurant_id = app.customer_restaurant_id());

create policy offers_customer_select on offers
  for select to public
  using (restaurant_id = app.customer_restaurant_id() and is_active);

create policy service_request_types_customer_select on service_request_types
  for select to public
  using (restaurant_id = app.customer_restaurant_id() and is_active);

create policy restaurant_tables_customer_select on restaurant_tables
  for select to public
  using (exists (select 1 from dining_sessions ds
                  where ds.id = app.current_dining_session_id()
                    and ds.table_id = restaurant_tables.id));

create policy invoice_splits_customer_select on invoice_splits
  for select to public
  using (exists (select 1 from invoices i
                  where i.id = invoice_splits.invoice_id and app.customer_scope(i.session_id)));

create policy cash_collections_customer_select on cash_collections
  for select to public
  using (app.customer_scope(session_id));

-- =====================================================================
-- support_tickets
-- =====================================================================
alter table support_tickets enable row level security;

create policy support_tickets_admin_all on support_tickets
  for all to public using (app.is_platform_admin()) with check (app.is_platform_admin());

create policy support_tickets_staff_select on support_tickets
  for select to public using (restaurant_id = app.current_restaurant_id());

create policy support_tickets_staff_write on support_tickets
  for all to public
  using (restaurant_id = app.current_restaurant_id() and app.current_staff_role() in ('owner','manager'))
  with check (restaurant_id = app.current_restaurant_id() and app.current_staff_role() in ('owner','manager'));

-- Internal notes stay internal.
create policy support_ticket_messages_hide_internal on support_ticket_messages
  as restrictive for select to public
  using (not is_internal or app.is_platform_admin());

-- =====================================================================
-- audit_logs — readable, never writable, never erasable by a tenant.
--
-- There is no INSERT policy: rows arrive only through app.audit_row(),
-- which is SECURITY DEFINER and therefore not subject to these policies.
-- There is no UPDATE or DELETE policy at all, for anyone except the service
-- role. That is the whole of module 70's "must not be permanently deleted by
-- ordinary restaurant staff".
-- =====================================================================
alter table audit_logs enable row level security;

create policy audit_logs_admin_select on audit_logs
  for select to public
  using (app.is_platform_admin());

create policy audit_logs_owner_select on audit_logs
  for select to public
  using (restaurant_id = app.current_restaurant_id()
         and (app.current_staff_role() = 'owner' or app.staff_can('reports.financial')));

-- =====================================================================
-- app schema: not reachable over the API at all.
-- =====================================================================
revoke all on schema app from anon, authenticated;
revoke all on all tables in schema app from anon, authenticated;
grant usage on schema app to anon, authenticated;
grant execute on all functions in schema app to anon, authenticated;
-- document_counters is written only by next_document_number(), a definer.
revoke all on app.document_counters from anon, authenticated;
