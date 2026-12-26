-- An optional per-order ETA override, never a status transition.
-- The original promised_minutes is preserved as the placement-time promise.
alter table public.orders add column estimated_ready_at timestamptz;
comment on column public.orders.estimated_ready_at is
  'Optional staff-adjusted ready estimate, not actual ready/served status.';

create function public.adjust_order_eta(p_order_id uuid, p_minutes_remaining integer)
returns jsonb language plpgsql security definer
set search_path = pg_catalog, public, app
as $$
declare
  v_order public.orders%rowtype;
  v_eta timestamptz;
begin
  if app.current_staff_id() is null then
    raise exception 'staff authentication required' using errcode = 'insufficient_privilege';
  end if;
  if p_minutes_remaining is null or p_minutes_remaining not between 1 and 360 then
    raise exception 'Enter a remaining time between 1 and 360 minutes' using errcode = 'invalid_parameter_value';
  end if;
  select * into v_order from public.orders where id = p_order_id for update;
  if not found then raise exception 'order not found' using errcode = 'no_data_found'; end if;
  perform app.require_session_access(v_order.session_id, 'order.update_kitchen');
  if v_order.status in ('ready','served','cancelled') or not exists (
    select 1 from public.order_items i where i.order_id = v_order.id
    and i.status in ('pending','accepted','preparing')
  ) then
    raise exception 'only active orders can have their ETA adjusted' using errcode = 'invalid_parameter_value';
  end if;
  v_eta := statement_timestamp() + make_interval(mins => p_minutes_remaining);
  update public.orders set estimated_ready_at = v_eta where id = v_order.id;
  insert into public.audit_logs (restaurant_id, branch_id, actor_staff_id, action, entity_table,
                                 entity_id, session_id, previous_value, updated_value, changed_fields)
  values (v_order.restaurant_id, v_order.branch_id, app.current_staff_id(), 'order.eta_updated',
          'orders', v_order.id, v_order.session_id,
          jsonb_build_object('estimated_ready_at', v_order.estimated_ready_at),
          jsonb_build_object('estimated_ready_at', v_eta), array['estimated_ready_at']);
  insert into public.realtime_events (restaurant_id, branch_id, scope, scope_id, event_key,
                                     subject_table, subject_id, payload)
  values (v_order.restaurant_id, v_order.branch_id, 'session', v_order.session_id,
          'order.eta_updated', 'orders', v_order.id, jsonb_build_object('estimated_ready_at', v_eta)),
         (v_order.restaurant_id, v_order.branch_id, 'branch', v_order.branch_id,
          'order.eta_updated', 'orders', v_order.id, jsonb_build_object('estimated_ready_at', v_eta));
  return jsonb_build_object('order_id', v_order.id, 'estimated_ready_at', v_eta);
end
$$;
revoke all on function public.adjust_order_eta(uuid, integer) from public, anon;
grant execute on function public.adjust_order_eta(uuid, integer) to authenticated;

-- Append a read-only ETA to the kitchen view, retaining all existing fields.
create or replace view public.v_kitchen_queue with (security_invoker = true) as
select
  oi.id                       as order_item_id,
  oi.restaurant_id,
  oi.branch_id,
  oi.session_id,
  oi.order_id,
  o.order_number,
  o.sequence_in_session,
  o.is_priority,
  o.placed_at,
  t.label                     as table_label,
  ks.id                       as station_id,
  ks.name                     as station_name,
  oi.item_name_snapshot,
  oi.variant_name_snapshot,
  oi.quantity,
  oi.cooking_instructions,
  oi.status,
  oi.prep_minutes,
  oi.is_complimentary,
  string_agg(oa.addon_name_snapshot, ', ' order by oa.addon_name_snapshot) as addons,
  -- Minutes since the order was placed, and how far past the promise it is.
  (extract(epoch from (now() - o.placed_at)) / 60)::integer           as age_minutes,
  greatest(0, (extract(epoch from (now() - o.placed_at)) / 60)::integer
              - (oi.prep_minutes + coalesce(b.prep_time_padding_min, 0)))
                                                                      as minutes_overdue,
  o.sequence_in_session > 1   as is_additional_order,
  coalesce(o.estimated_ready_at, o.placed_at + make_interval(mins => o.promised_minutes)) as estimated_ready_at
from order_items oi
join orders o   on o.id = oi.order_id
join restaurant_tables t on t.id = o.table_id
join branches b on b.id = oi.branch_id
left join kitchen_stations ks on ks.id = oi.station_id
left join order_item_addons oa on oa.order_item_id = oi.id
where oi.status in ('pending','accepted','preparing','ready')
group by oi.id, o.id, t.label, ks.id, ks.name, b.prep_time_padding_min;


-- Same scoped invoker snapshot; add authoritative clock and per-order ETA.
create or replace function public.guest_session_snapshot()
returns jsonb
language sql stable security invoker
set search_path = pg_catalog, public
as $$
  select case when app.current_dining_session_id() is null then null
    else jsonb_build_object(
      'version', public.guest_session_version(),
      'server_now', statement_timestamp(),
      'orders', coalesce((
        select jsonb_agg(to_jsonb(o) order by o.sequence_in_session, o.id)
        from (
          select r.id, r.order_number, r.sequence_in_session, r.status,
                 r.placed_at, r.promised_minutes,
                 coalesce(r.estimated_ready_at, r.placed_at + make_interval(mins => r.promised_minutes)) as estimated_ready_at,
                 coalesce((
                   select jsonb_agg(to_jsonb(i) order by i.id)
                   from (
                     select id, item_name_snapshot, variant_name_snapshot,
                            quantity, status, line_total_paise
                     from public.order_items
                     where order_id = r.id
                   ) i
                 ), '[]'::jsonb) as order_items
          from public.orders r
          where app.customer_scope(r.session_id)
        ) o
      ), '[]'::jsonb),
      'preview', (
        select to_jsonb(b) from (
          select session_id, table_label, session_status, bill_requested_at,
                 total_items, served_items, outstanding_items, billing_eligible,
                 gross_paise, estimated_tax_paise, estimated_total_paise,
                 invoice_id, invoice_number, invoice_status,
                 invoice_total_paise, invoice_balance_paise
          from public.v_session_bill_preview
          where session_id = app.current_dining_session_id()
        ) b
      ),
      'requests', coalesce((
        select jsonb_agg(to_jsonb(s) order by s.requested_at, s.id)
        from (
          select id, type_label_snapshot as type_label, status, requested_at
          from public.service_requests
          where app.customer_scope(session_id)
            and status in ('open', 'acknowledged', 'escalated')
        ) s
      ), '[]'::jsonb),
      'payments', coalesce((
        select jsonb_agg(to_jsonb(p) - 'created_at' order by p.created_at desc, p.id)
        from (
          select id, method, status, amount_paise, payment_reference,
                 upi_intent_url, upi_payee_snapshot, claimed_at, claimed_utr,
                 rejection_reason, created_at
          from public.payments
          where app.customer_scope(session_id)
        ) p
      ), '[]'::jsonb)
    ) end;
$$;

revoke all on function public.guest_session_snapshot() from public, authenticated, service_role;
grant execute on function public.guest_session_snapshot() to anon;
