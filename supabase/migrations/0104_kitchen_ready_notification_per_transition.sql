-- A dish can legitimately go ready -> preparing -> ready after a correction.
-- The old key was per item for its whole lifetime, so a second ready transition
-- conflicted with the earlier notification and rolled back the kitchen action.
-- Use the append-only status event ID as a deterministic transition identifier.
-- The existing locked-item same-status early return still deduplicates retries;
-- a genuine new ready transition alerts the currently responsible waiter.
-- No notification history, policies or constraints are removed.

create or replace function update_kitchen_item_status(
  p_order_item_id uuid,
  p_status        text
)
returns jsonb
language plpgsql
security definer
set search_path = public, app
as $$
declare
  oi        record;
  tbl       record;
  v_staff   uuid := app.current_staff_id();
  v_waiter  uuid;
  v_next    app.order_item_status;
  v_ready_event_id bigint;
begin
  if v_staff is null then
    raise exception 'staff authentication required' using errcode = 'insufficient_privilege';
  end if;
  if p_status not in ('accepted','preparing','ready') then
    raise exception 'kitchen may set accepted, preparing or ready only'
      using errcode = 'invalid_parameter_value';
  end if;
  v_next := p_status::app.order_item_status;

  select * into oi from order_items where id = p_order_item_id for update;
  if not found then
    raise exception 'order item not found' using errcode = 'no_data_found';
  end if;

  perform app.require_session_access(oi.session_id, 'order.update_kitchen');

  if oi.status in ('served','cancelled') then
    raise exception 'this item is already %', oi.status using errcode = 'invalid_parameter_value';
  end if;
  if oi.status = v_next then
    return jsonb_build_object('order_item_id', oi.id, 'status', p_status, 'already', true);
  end if;

  -- Every stage at or before the new one gets a time, and a stage that
  -- already has one keeps it.
  update order_items set
    status       = v_next,
    accepted_at  = case when v_next in ('accepted','preparing','ready')
                        then coalesce(accepted_at, now()) else accepted_at end,
    preparing_at = case when v_next in ('preparing','ready')
                        then coalesce(preparing_at, now()) else preparing_at end,
    ready_at     = case when v_next = 'ready' then now() else ready_at end
  where id = p_order_item_id;

  update orders o set
    status       = v_next::text::app.order_status,
    accepted_at  = case when v_next in ('accepted','preparing','ready')
                        then coalesce(o.accepted_at, now()) else o.accepted_at end,
    preparing_at = case when v_next in ('preparing','ready')
                        then coalesce(o.preparing_at, now()) else o.preparing_at end,
    ready_at     = case when v_next = 'ready' then now() else o.ready_at end
  where o.id = oi.order_id
    and (v_next <> 'ready' or not exists (
          select 1 from order_items x
          where x.order_id = o.id and x.status not in ('ready','served','cancelled')));

  -- Food ready goes to exactly one waiter (module 10).
  if v_next = 'ready' then
    v_waiter := app.responsible_waiter_for_session(oi.session_id);
    select t.* into tbl
    from restaurant_tables t join dining_sessions d on d.table_id = t.id
    where d.id = oi.session_id;

    if v_waiter is not null then
      -- The AFTER UPDATE status-log trigger has written this row in the
      -- same transaction; the item lock serializes changes for this item.
      select e.id into strict v_ready_event_id
      from order_item_events e
      where e.order_item_id = oi.id and e.to_status = 'ready'
      order by e.id desc limit 1;

      insert into notifications (
        restaurant_id, branch_id, event_key, recipient_staff_id, title, body,
        priority, subject_table, subject_id, session_id, table_id, deep_link, dedupe_key, payload
      ) values (
        oi.restaurant_id, oi.branch_id, 'item.ready', v_waiter,
        'Ready — table ' || tbl.label, oi.item_name_snapshot,
        1, 'order_items', oi.id, oi.session_id, tbl.id,
        '/waiter/pickup/' || oi.id, 'item.ready:' || oi.id || ':' || v_ready_event_id,
        jsonb_build_object('table_number', tbl.label, 'food_item', oi.item_name_snapshot)
      ) on conflict (restaurant_id, dedupe_key) where dedupe_key is not null do nothing;
    end if;
  end if;

  insert into realtime_events (restaurant_id, branch_id, scope, scope_id, event_key,
                               subject_table, subject_id, payload)
  values
    (oi.restaurant_id, oi.branch_id, 'session', oi.session_id, 'item.' || p_status,
     'order_items', oi.id,
     jsonb_build_object('name', oi.item_name_snapshot, 'status', p_status)),
    (oi.restaurant_id, oi.branch_id, 'branch', oi.branch_id, 'item.' || p_status,
     'order_items', oi.id, jsonb_build_object('session_id', oi.session_id));

  return jsonb_build_object('order_item_id', oi.id, 'status', p_status,
                            'notified_waiter_id', v_waiter, 'already', false);
end;
$$;

revoke all on function update_kitchen_item_status(uuid, text) from public;
grant execute on function update_kitchen_item_status(uuid, text) to authenticated;
