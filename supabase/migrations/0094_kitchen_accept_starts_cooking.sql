-- Accepting a ticket is starting it.
--
-- The board used to ask the kitchen for three taps per dish: Accept, then
-- "Start cooking", then "Mark ready". The middle one was a lie about how a
-- kitchen works. A cook reads a ticket, decides it can be made, and puts a
-- pan on — those are the same motion, seconds apart, and nobody walks back
-- to a screen in between to say so. So the board now sends `preparing`
-- where it used to send `accepted`, and the middle tap is gone.
--
-- That leaves one honest problem for this function to solve. The item's
-- timestamps are three separate columns, and the old code stamped only the
-- one matching the status it was handed. Jump straight to `preparing` and
-- `accepted_at` stays null forever — so every report that measures how long
-- a ticket sat before the kitchen looked at it would read null, or worse,
-- would quietly count the order as never accepted.
--
-- It was accepted. At the same instant it was started, which is exactly
-- what the kitchen did. So when an item (or an order) moves forward past a
-- stage it never sat in, the earlier timestamp is filled in with the same
-- `now()`. accepted_at = preparing_at is not a fudge: it is the true
-- record of a cook who accepted and started in one motion.
--
-- `coalesce` guards the other direction too. A dish genuinely corrected
-- backwards — ready tapped by mistake, pulled back to preparing — must not
-- have its original accepted_at overwritten with a later time. An existing
-- stamp always wins; these clauses only ever fill a null.
--
-- The status ladder itself is unchanged, and `accepted` remains a legal
-- status: rows already sitting in it keep working, and the board still
-- offers them "Start cooking" so they can be moved on.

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
      insert into notifications (
        restaurant_id, branch_id, event_key, recipient_staff_id, title, body,
        priority, subject_table, subject_id, session_id, table_id, deep_link, dedupe_key, payload
      ) values (
        oi.restaurant_id, oi.branch_id, 'item.ready', v_waiter,
        'Ready — table ' || tbl.label, oi.item_name_snapshot,
        1, 'order_items', oi.id, oi.session_id, tbl.id,
        '/waiter/pickup/' || oi.id, 'item.ready:' || oi.id,
        jsonb_build_object('table_number', tbl.label, 'food_item', oi.item_name_snapshot)
      );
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
