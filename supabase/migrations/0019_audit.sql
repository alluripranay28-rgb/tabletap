-- =====================================================================
-- 0019_audit.sql
-- Audit logging for every sensitive action, and the generic trigger that
-- records it without each feature having to remember to.
-- Modules: 69, 70
-- =====================================================================

create table audit_logs (
  id                      bigserial primary key,

  -- Tenancy. restaurant_id is nullable only for platform-level actions.
  restaurant_id           uuid references restaurants(id) on delete set null,
  branch_id               uuid references branches(id) on delete set null,

  -- Who
  actor_kind              text not null default 'staff'
                            check (actor_kind in ('staff','platform_admin','customer','system','agent')),
  actor_staff_id          uuid references staff(id) on delete set null,
  actor_admin_id          uuid references platform_admins(id) on delete set null,
  actor_auth_user_id      uuid,
  actor_label             text,

  -- What
  action                  text not null,
  entity_table            text not null,
  entity_id               uuid,

  -- Business context module 70 asks for by name.
  table_label             text,
  session_id              uuid,
  order_reference         text,
  invoice_reference       text,
  amount_paise            bigint,

  previous_value          jsonb,
  updated_value           jsonb,
  changed_fields          text[],
  reason                  text,
  approval_request_id     uuid references approval_requests(id) on delete set null,

  occurred_at             timestamptz not null default now()
);

create index audit_logs_restaurant_idx on audit_logs (restaurant_id, occurred_at desc);
create index audit_logs_entity_idx on audit_logs (entity_table, entity_id, occurred_at desc);
create index audit_logs_actor_idx on audit_logs (actor_staff_id, occurred_at desc);
create index audit_logs_action_idx on audit_logs (restaurant_id, action, occurred_at desc);
create index audit_logs_session_idx on audit_logs (session_id) where session_id is not null;

comment on table audit_logs is
  'Append-only. No UPDATE or DELETE policy is granted to any restaurant role
   in 0020, so ordinary staff — including owners — cannot rewrite or erase
   financial and security history (module 70). Retention trimming is a
   platform operation performed with the service role.';

-- ---------------------------------------------------------------------
-- Generic audit trigger.
--
-- Attach with:
--   create trigger trg_audit_<table>
--     after insert or update or delete on <table>
--     for each row execute function app.audit_row('<action_prefix>');
--
-- It records the changed fields only, so a wide table does not produce a
-- wide diff on every touch.
-- ---------------------------------------------------------------------
create or replace function app.audit_row()
returns trigger
language plpgsql
security definer
set search_path = public, app
as $$
declare
  v_prefix      text := coalesce(tg_argv[0], tg_table_name);
  v_action      text;
  v_old         jsonb;
  v_new         jsonb;
  v_changed     text[];
  v_restaurant  uuid;
  v_branch      uuid;
  v_entity_id   uuid;
  v_amount      bigint;
  v_session     uuid;
  v_staff       uuid := app.current_staff_id();
begin
  v_action := v_prefix || '.' || lower(tg_op);

  if tg_op = 'DELETE' then
    v_old := to_jsonb(old);
    v_new := null;
  elsif tg_op = 'INSERT' then
    v_old := null;
    v_new := to_jsonb(new);
  else
    v_old := to_jsonb(old);
    v_new := to_jsonb(new);
    select array_agg(key order by key) into v_changed
    from jsonb_each(v_new) n
    where n.value is distinct from (v_old -> n.key);

    -- Nothing of substance changed (e.g. only updated_at moved): skip.
    if v_changed is null or v_changed = array['updated_at'] then
      return null;
    end if;
  end if;

  v_restaurant := nullif(coalesce(v_new, v_old) ->> 'restaurant_id', '')::uuid;
  v_branch     := nullif(coalesce(v_new, v_old) ->> 'branch_id', '')::uuid;
  v_entity_id  := nullif(coalesce(v_new, v_old) ->> 'id', '')::uuid;
  v_session    := nullif(coalesce(v_new, v_old) ->> 'session_id', '')::uuid;
  v_amount     := nullif(coalesce(
                    coalesce(v_new, v_old) ->> 'amount_paise',
                    coalesce(v_new, v_old) ->> 'total_paise'), '')::bigint;

  insert into audit_logs (
    restaurant_id, branch_id, actor_kind, actor_staff_id, actor_auth_user_id,
    action, entity_table, entity_id, session_id, amount_paise,
    previous_value, updated_value, changed_fields, reason
  ) values (
    v_restaurant, v_branch,
    case when v_staff is not null then 'staff'
         when app.is_platform_admin() then 'platform_admin'
         when app.current_dining_session_id() is not null then 'customer'
         else 'system' end,
    v_staff, auth.uid(),
    v_action, tg_table_name, v_entity_id, v_session, v_amount,
    v_old, v_new, v_changed,
    coalesce(
      coalesce(v_new, v_old) ->> 'reason',
      coalesce(v_new, v_old) ->> 'cancel_reason',
      coalesce(v_new, v_old) ->> 'void_reason',
      coalesce(v_new, v_old) ->> 'rejection_reason')
  );

  return null;
end;
$$;

-- ---------------------------------------------------------------------
-- Attach to everything that moves money, grants authority or erases
-- evidence. Deliberately not attached to orders/order_items: those already
-- have order_item_events, and auditing every kitchen tick would bury the
-- signal module 70 is actually asking for.
-- ---------------------------------------------------------------------
create trigger trg_audit_invoices
  after insert or update or delete on invoices
  for each row execute function app.audit_row('invoice');

create trigger trg_audit_invoice_discounts
  after insert or update or delete on invoice_discounts
  for each row execute function app.audit_row('discount');

create trigger trg_audit_payments
  after insert or update or delete on payments
  for each row execute function app.audit_row('payment');

create trigger trg_audit_refunds
  after insert or update or delete on refunds
  for each row execute function app.audit_row('refund');

create trigger trg_audit_cash_collections
  after insert or update or delete on cash_collections
  for each row execute function app.audit_row('cash');

create trigger trg_audit_shifts
  after insert or update or delete on shifts
  for each row execute function app.audit_row('shift');

create trigger trg_audit_staff
  after insert or update or delete on staff
  for each row execute function app.audit_row('staff');

create trigger trg_audit_staff_permission_overrides
  after insert or update or delete on staff_permission_overrides
  for each row execute function app.audit_row('permission');

create trigger trg_audit_approval_requests
  after insert or update or delete on approval_requests
  for each row execute function app.audit_row('approval');

create trigger trg_audit_waiter_assignments
  after insert or update or delete on waiter_assignments
  for each row execute function app.audit_row('waiter_assignment');

create trigger trg_audit_table_transfers
  after insert on table_transfers
  for each row execute function app.audit_row('table_transfer');

create trigger trg_audit_session_groups
  after insert or update on dining_session_groups
  for each row execute function app.audit_row('table_merge');

create trigger trg_audit_order_modifications
  after insert on order_modifications
  for each row execute function app.audit_row('order_modification');

create trigger trg_audit_upi_configs
  after insert or update or delete on upi_configs
  for each row execute function app.audit_row('upi_config');

create trigger trg_audit_subscriptions
  after insert or update or delete on subscriptions
  for each row execute function app.audit_row('subscription');

create trigger trg_audit_feature_overrides
  after insert or update or delete on restaurant_feature_overrides
  for each row execute function app.audit_row('feature_override');

create trigger trg_audit_whatsapp_connections
  after insert or update or delete on whatsapp_connections
  for each row execute function app.audit_row('whatsapp_connection');

create trigger trg_audit_menu_items
  after update on menu_items
  for each row execute function app.audit_row('menu_item');

create trigger trg_audit_restaurants
  after update on restaurants
  for each row execute function app.audit_row('restaurant');

create trigger trg_audit_branches
  after update on branches
  for each row execute function app.audit_row('branch');
