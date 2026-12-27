-- Kitchen refusal is narrower than the manager's financial correction RPCs:
-- an untouched order only, no permission to cancel a started dish or bill.
create or replace function public.reject_kitchen_order(p_order_id uuid, p_reason text)
returns jsonb
language plpgsql
security definer
set search_path = public, app
as $$
declare
  ord record;
  it record;
  v_staff uuid := app.current_staff_id();
  v_lock record;
  v_count int;
  v_reason text := trim(p_reason);
begin
  if v_staff is null then
    raise exception 'staff authentication required' using errcode = 'insufficient_privilege';
  end if;
  if coalesce(length(v_reason), 0) < 3 or length(v_reason) > 250 then
    raise exception 'Enter a rejection reason between 3 and 250 characters'
      using errcode = 'invalid_parameter_value', hint = 'reason_required';
  end if;

  select * into ord from orders where id = p_order_id;
  if not found then
    raise exception 'order not found' using errcode = 'no_data_found';
  end if;
  perform app.require_session_access(ord.session_id, 'order.update_kitchen');

  -- Lock every dish before the order, as kitchen progress locks a dish before
  -- updating its parent. Lock the bill group sessions against invoice issuance.
  perform 1 from order_items where order_id = p_order_id order by id for update;
  perform 1 from dining_sessions
    where id in (select app.sessions_in_bill_group(ord.session_id))
    order by id for update;
  select * into ord from orders where id = p_order_id for update;
  perform app.require_session_access(ord.session_id, 'order.update_kitchen');

  if ord.status = 'cancelled' and not exists (
    select 1 from order_items where order_id = p_order_id and status <> 'cancelled'
  ) then
    return jsonb_build_object('order_id', p_order_id, 'rejected_items', 0, 'already', true);
  end if;

  select count(*) into v_count from order_items where order_id = p_order_id;
  if ord.status <> 'pending' or v_count = 0 or exists (
    select 1 from order_items where order_id = p_order_id and status <> 'pending'
  ) then
    raise exception 'This order has already changed or started. Ask a manager to make corrections.'
      using errcode = 'invalid_parameter_value', hint = 'order_already_started';
  end if;

  select * into v_lock from app.session_bill_locked(ord.session_id);
  if v_lock.invoice_id is not null then
    raise exception 'A bill already exists. Ask a manager to make corrections.'
      using errcode = 'invalid_parameter_value', hint = 'bill_locked';
  end if;

  -- Same durable cancellation state and audit fields as cancel_order_item.
  -- No cancellation chit is needed for food the kitchen has not started.
  update order_items set status = 'cancelled', cancelled_at = now(),
    cancelled_by = v_staff, cancel_reason = v_reason, cancelled_after_prep = false
  where order_id = p_order_id;
  update orders set status = 'cancelled', cancelled_at = now() where id = p_order_id;

  -- Reuse established cancellation notifications/invalidation for staff and guest
  -- screens. Keep one event per item, matching the existing cancellation flow.
  for it in select * from order_items where order_id = p_order_id loop
    insert into realtime_events (restaurant_id, branch_id, scope, scope_id,
      event_key, subject_table, subject_id, payload)
    select it.restaurant_id, it.branch_id, scope.kind, scope.id, 'order.cancelled',
      'order_items', it.id, jsonb_build_object('item', it.item_name_snapshot,
        'after_prep', false, 'reason', v_reason)
    from (values ('branch', it.branch_id), ('session', it.session_id)) as scope(kind, id);
  end loop;

  -- One staff notification per rejected ticket, not a burst for every dish.
  insert into notifications (restaurant_id, branch_id, session_id, recipient_staff_id,
    event_key, title, body, subject_table, subject_id, payload)
  select ord.restaurant_id, ord.branch_id, ord.session_id, s.id,
    'order.cancelled', 'Order #' || ord.order_number || ' rejected by kitchen',
    v_reason, 'orders', ord.id,
    jsonb_build_object('order_number', ord.order_number, 'reason', v_reason)
  from staff s
  where s.restaurant_id = ord.restaurant_id and s.is_active
    and s.branch_id is not distinct from ord.branch_id
    and (s.role in ('manager', 'cashier') or (s.role = 'waiter' and s.is_on_duty));

  return jsonb_build_object('order_id', p_order_id, 'rejected_items', v_count, 'already', false);
end;
$$;

revoke all on function public.reject_kitchen_order(uuid, text) from public, anon;
grant execute on function public.reject_kitchen_order(uuid, text) to authenticated;
