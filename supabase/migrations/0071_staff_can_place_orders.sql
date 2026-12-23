-- 0071 — a waiter could not place an order. Nobody had ever tried.
--
-- place_order has carried this since 0022:
--
--     if access.is_staff then
--       v_verdict := 'staff_bypass';
--       geo := null;                                  -- (a)
--     else
--       select * into geo from app.branch_allows_ordering_from(...);
--     end if;
--     ...
--     case when geo is null then null else geo.distance_m end   -- (b)
--
-- `geo` is declared `record`. Assigning NULL to a record variable in
-- PL/pgSQL does not give it a row shape, so after (a) the variable is still
-- UNASSIGNED — and (b), which reads like a careful null guard, raises
--
--     record "geo" is not assigned yet
--     DETAIL: The tuple structure of a not-yet-assigned record is indeterminate.
--
-- rather than evaluating to null. `x is null` works on a record that holds a
-- row; it cannot work on one that holds nothing, because there is no tuple
-- to test. So every order a staff member placed for a guest failed outright
-- — module 10's waiter-placed order, and the manager's too.
--
-- 282 tests did not catch it because every one of them places orders as a
-- guest, through actAsGuest, with coordinates. The staff branch is the one
-- the geofence exists to skip, and skipping it is what broke. Found by
-- driving the real RPCs on the live database while checking the reports:
-- the first order placed as the owner raised it immediately.
--
-- The fix does not try to make the record answer the question. A scalar
-- holds the distance, set where the distance is known and null where it is
-- not, which is what the insert actually needed.

create or replace function place_order(
  p_session_id        uuid,
  p_client_request_id text,
  p_items             jsonb,
  p_latitude          double precision default null,
  p_longitude         double precision default null,
  p_accuracy          double precision default null,
  p_instructions      text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, app
as $$
declare
  access      record;
  ds          record;
  br          record;
  tbl         record;
  geo         record;
  -- Set from `geo` when the geofence runs, and left null when it does not.
  -- See the migration header: `geo` alone could not answer this.
  v_distance_m numeric;
  existing    record;
  v_order_id  uuid;
  v_order_no  bigint;
  v_sequence  integer;
  v_subtotal  bigint := 0;
  v_prep_max  integer := 0;
  elem        jsonb;
  mi          record;
  -- Scalars rather than a record: a RECORD variable cannot represent
  -- "no variant chosen" (assigning NULL to it leaves it unassigned, and
  -- reading a field then raises), and most items have no variant.
  v_var_id        uuid;
  v_var_name      text;
  v_var_price     bigint;
  v_var_prep      integer;
  v_var_available boolean;
  v_unit      bigint;
  v_addon_sum bigint;
  v_item_id   uuid;
  v_qty       integer;
  v_station   uuid;
  v_oi_id     uuid;
  v_verdict   text;
  v_items_out jsonb := '[]'::jsonb;
  v_kot       record;
begin
  if p_client_request_id is null or length(p_client_request_id) < 8 then
    raise exception 'a client_request_id of at least 8 characters is required'
      using errcode = 'invalid_parameter_value', hint = 'idempotency';
  end if;

  if p_items is null or jsonb_typeof(p_items) <> 'array' or jsonb_array_length(p_items) = 0 then
    raise exception 'no items supplied' using errcode = 'invalid_parameter_value';
  end if;

  select * into access from app.require_session_access(p_session_id);

  -- Lock the session for the rest of the transaction. Two phones at the same
  -- table pressing Place Order simultaneously serialise here.
  select * into ds from dining_sessions where id = p_session_id for update;

  -- Idempotency. A retried submission returns the original order rather than
  -- creating a second one (module 6).
  select o.id, o.order_number into existing
  from orders o
  where o.session_id = p_session_id and o.client_request_id = p_client_request_id;
  if found then
    return jsonb_build_object(
      'order_id', existing.id,
      'order_number', existing.order_number,
      'duplicate', true);
  end if;

  if ds.status <> 'open' then
    raise exception 'this table is no longer accepting orders (session is %)', ds.status
      using errcode = 'invalid_parameter_value', hint = 'session_not_open';
  end if;

  select * into br  from branches where id = ds.branch_id;
  select * into tbl from restaurant_tables where id = ds.table_id;

  if not app.restaurant_can_operate(ds.restaurant_id) then
    raise exception 'this restaurant is not currently active'
      using errcode = 'insufficient_privilege', hint = 'restaurant_suspended';
  end if;

  -- Manager emergency controls (module 43) apply to guests, not to staff
  -- taking an order at the table.
  if not access.is_staff then
    if br.ordering_paused then
      raise exception 'ordering is paused: %', coalesce(br.ordering_paused_reason, 'please ask your server')
        using errcode = 'invalid_parameter_value', hint = 'ordering_paused';
    end if;
    if tbl.ordering_disabled then
      raise exception 'ordering is disabled for this table'
        using errcode = 'invalid_parameter_value', hint = 'table_ordering_disabled';
    end if;
  end if;

  -- Geofence (module 4). Staff are exempt and the exemption is recorded.
  if access.is_staff then
    v_verdict := 'staff_bypass';
    v_distance_m := null;
  else
    select * into geo from app.branch_allows_ordering_from(ds.branch_id, p_latitude, p_longitude, p_accuracy);
    v_verdict := geo.reason;
    v_distance_m := geo.distance_m;
    if not geo.allowed then
      raise exception 'order blocked by location check: %', geo.reason
        using errcode = 'insufficient_privilege', hint = 'geofence:' || geo.reason;
    end if;
  end if;

  v_order_no := app.next_document_number(ds.restaurant_id, null, 'order');
  select coalesce(max(sequence_in_session), 0) + 1 into v_sequence
  from orders where session_id = p_session_id;

  insert into orders (
    restaurant_id, branch_id, session_id, table_id, order_number, sequence_in_session,
    status, placed_by, placed_by_staff_id, client_request_id,
    geo_latitude, geo_longitude, geo_accuracy_m, geo_distance_m, geo_verdict,
    special_instructions
  ) values (
    ds.restaurant_id, ds.branch_id, p_session_id, ds.table_id, v_order_no, v_sequence,
    'pending',
    case when access.is_staff then 'waiter' else 'customer' end,
    access.staff_id, p_client_request_id,
    p_latitude, p_longitude, p_accuracy,
    v_distance_m, v_verdict,
    p_instructions
  ) returning id into v_order_id;

  -- Build the lines. Prices come from the menu, never from the payload.
  for elem in select * from jsonb_array_elements(p_items)
  loop
    v_item_id := (elem ->> 'item_id')::uuid;
    v_qty     := coalesce((elem ->> 'quantity')::integer, 1);

    if v_qty < 1 or v_qty > 99 then
      raise exception 'invalid quantity % for item %', v_qty, v_item_id
        using errcode = 'invalid_parameter_value';
    end if;

    select * into mi from menu_items where id = v_item_id and restaurant_id = ds.restaurant_id;
    if not found then
      raise exception 'menu item % does not belong to this restaurant', v_item_id
        using errcode = 'invalid_parameter_value';
    end if;

    if not access.is_staff and not app.item_orderable_now(v_item_id) then
      raise exception '% is not available right now', mi.name
        using errcode = 'invalid_parameter_value', hint = 'item_unavailable';
    end if;

    v_unit := mi.base_price_paise;
    v_var_id := null; v_var_name := null; v_var_price := null;
    v_var_prep := 0;  v_var_available := true;

    if (elem ->> 'variant_id') is not null then
      select v.id, v.name, v.price_paise, v.prep_minutes_delta, v.is_available
        into v_var_id, v_var_name, v_var_price, v_var_prep, v_var_available
      from menu_item_variants v
      where v.id = (elem ->> 'variant_id')::uuid and v.item_id = v_item_id;
      if not found then
        raise exception 'variant % is not a variant of %', elem ->> 'variant_id', mi.name
          using errcode = 'invalid_parameter_value';
      end if;
    else
      -- No variant named, but the item may define one as default. Pricing an
      -- item at its base price when a Half/Full choice exists would undercharge.
      select v.id, v.name, v.price_paise, v.prep_minutes_delta, v.is_available
        into v_var_id, v_var_name, v_var_price, v_var_prep, v_var_available
      from menu_item_variants v
      where v.item_id = v_item_id and v.is_default
      limit 1;
    end if;

    if v_var_id is not null then
      if not v_var_available and not access.is_staff then
        raise exception '% (%) is not available right now', mi.name, v_var_name
          using errcode = 'invalid_parameter_value', hint = 'variant_unavailable';
      end if;
      v_unit := v_var_price;
    end if;

    -- Add-ons, priced from the catalogue and restricted to groups actually
    -- attached to this item.
    v_addon_sum := 0;
    if (elem -> 'addon_ids') is not null and jsonb_typeof(elem -> 'addon_ids') = 'array' then
      select coalesce(sum(a.price_paise), 0) into v_addon_sum
      from addons a
      join menu_item_addon_groups mag on mag.group_id = a.group_id and mag.item_id = v_item_id
      where a.id in (select (value #>> '{}')::uuid from jsonb_array_elements(elem -> 'addon_ids'))
        and a.restaurant_id = ds.restaurant_id
        and a.is_available;
    end if;

    -- Station routing (module 9): the item's own station, else the first
    -- station configured for its category.
    v_station := mi.station_id;
    if v_station is null then
      select ks.id into v_station
      from kitchen_stations ks
      where ks.branch_id = ds.branch_id
        and ks.is_active
        and mi.category_id = any (ks.category_ids)
      order by ks.sort_order
      limit 1;
    end if;

    insert into order_items (
      restaurant_id, branch_id, session_id, order_id,
      item_id, variant_id, station_id,
      item_name_snapshot, variant_name_snapshot,
      unit_price_paise, addons_price_paise, quantity,
      tax_rate_bp, status, cooking_instructions, prep_minutes
    ) values (
      ds.restaurant_id, ds.branch_id, p_session_id, v_order_id,
      v_item_id, v_var_id, v_station,
      mi.name, v_var_name,
      v_unit, v_addon_sum, v_qty,
      coalesce(mi.tax_rate_bp, br.default_tax_rate_bp),
      'pending', nullif(elem ->> 'instructions', ''),
      mi.prep_minutes + coalesce(v_var_prep, 0)
    ) returning id into v_oi_id;

    if (elem -> 'addon_ids') is not null and jsonb_typeof(elem -> 'addon_ids') = 'array' then
      insert into order_item_addons (restaurant_id, order_item_id, addon_id, addon_name_snapshot, price_paise)
      select ds.restaurant_id, v_oi_id, a.id, a.name, a.price_paise
      from addons a
      join menu_item_addon_groups mag on mag.group_id = a.group_id and mag.item_id = v_item_id
      where a.id in (select (value #>> '{}')::uuid from jsonb_array_elements(elem -> 'addon_ids'))
        and a.restaurant_id = ds.restaurant_id
        and a.is_available;
    end if;

    v_subtotal := v_subtotal + (v_unit + v_addon_sum) * v_qty;
    v_prep_max := greatest(v_prep_max, mi.prep_minutes + coalesce(v_var_prep, 0));
    v_items_out := v_items_out || jsonb_build_object(
      'order_item_id', v_oi_id, 'name', mi.name, 'quantity', v_qty,
      'line_total_paise', (v_unit + v_addon_sum) * v_qty);
  end loop;

  update orders
     set subtotal_paise  = v_subtotal,
         promised_minutes = v_prep_max + coalesce(br.prep_time_padding_min, 0)
   where id = v_order_id;

  -- One KOT per station involved in this order (module 9).
  for v_kot in
    select distinct oi.station_id from order_items oi where oi.order_id = v_order_id
  loop
    with t as (
      insert into kot_tickets (restaurant_id, branch_id, session_id, order_id, station_id,
                               kot_number, kind, table_label_snapshot)
      values (ds.restaurant_id, ds.branch_id, p_session_id, v_order_id, v_kot.station_id,
              app.next_document_number(ds.restaurant_id, null, 'kot'),
              case when v_sequence > 1 then 'additional' else 'new' end,
              tbl.label)
      returning id
    )
    insert into kot_ticket_items (kot_id, order_item_id)
    select t.id, oi.id
    from t, order_items oi
    where oi.order_id = v_order_id
      and oi.station_id is not distinct from v_kot.station_id;
  end loop;

  -- Tell the kitchen. One row per on-duty kitchen member, never a broadcast.
  insert into notifications (
    restaurant_id, branch_id, event_key, recipient_staff_id, title, body,
    priority, subject_table, subject_id, session_id, table_id, deep_link, dedupe_key, payload
  )
  select
    ds.restaurant_id, ds.branch_id,
    case when v_sequence > 1 then 'order.additional' else 'order.placed' end,
    s.id,
    case when v_sequence > 1 then 'Additional order — table ' || tbl.label
         else 'New order — table ' || tbl.label end,
    jsonb_array_length(p_items)::text || ' item(s)',
    1, 'orders', v_order_id, p_session_id, ds.table_id,
    '/kitchen/orders/' || v_order_id,
    'order.placed:' || v_order_id || ':' || s.id,
    jsonb_build_object('table_number', tbl.label, 'order_number', v_order_no,
                       'item_count', jsonb_array_length(p_items))
  from staff s
  where s.branch_id = ds.branch_id
    and s.role = 'kitchen'
    and s.is_active
    and s.is_on_duty;

  insert into realtime_events (restaurant_id, branch_id, scope, scope_id, event_key,
                               subject_table, subject_id, payload)
  values
    (ds.restaurant_id, ds.branch_id, 'branch',  ds.branch_id, 'order.placed', 'orders', v_order_id,
     jsonb_build_object('order_number', v_order_no, 'table_label', tbl.label, 'session_id', p_session_id)),
    (ds.restaurant_id, ds.branch_id, 'session', p_session_id, 'order.placed', 'orders', v_order_id,
     jsonb_build_object('order_number', v_order_no, 'items', v_items_out));

  return jsonb_build_object(
    'order_id',          v_order_id,
    'order_number',      v_order_no,
    'sequence',          v_sequence,
    'subtotal_paise',    v_subtotal,
    'promised_minutes',  v_prep_max + coalesce(br.prep_time_padding_min, 0),
    'geo_verdict',       v_verdict,
    'items',             v_items_out,
    'duplicate',         false);
end;
$$;
