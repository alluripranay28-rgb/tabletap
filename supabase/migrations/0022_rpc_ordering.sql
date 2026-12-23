-- =====================================================================
-- 0022_rpc_ordering.sql
-- Transactional entry points for the ordering path.
--
-- These exist because the guarantees the spec asks for cannot be expressed
-- as table policies alone. Placing an order must, in one transaction:
-- validate the geofence, confirm the session is open, re-read live prices
-- from the menu, confirm availability, allocate a gapless order number, and
-- collapse duplicate submissions. Doing that client-side, or across several
-- round trips, is how fake orders and price manipulation get in.
--
-- Every function is SECURITY DEFINER and performs its own authorisation as
-- its first act. They run as the owner, so RLS does not apply inside them —
-- which is precisely why the checks below are not optional.
-- Modules: 2, 4, 6, 8, 9, 12, 13
-- =====================================================================

-- Raise unless the caller is the guest of this session or staff of its branch.
create or replace function app.require_session_access(p_session_id uuid, p_staff_permission text default null)
returns table (is_staff boolean, staff_id uuid, restaurant_id uuid, branch_id uuid)
language plpgsql
stable
security definer
set search_path = public, app
as $$
declare
  ds       record;
  v_staff  uuid := app.current_staff_id();
begin
  select d.restaurant_id, d.branch_id into ds
  from dining_sessions d where d.id = p_session_id;

  if not found then
    raise exception 'dining session not found' using errcode = 'no_data_found';
  end if;

  if v_staff is not null then
    if not app.staff_in_branch(ds.branch_id) then
      raise exception 'not permitted for this branch' using errcode = 'insufficient_privilege';
    end if;
    if p_staff_permission is not null and not app.staff_can(p_staff_permission) then
      raise exception 'permission % required', p_staff_permission using errcode = 'insufficient_privilege';
    end if;
    return query select true, v_staff, ds.restaurant_id, ds.branch_id;
    return;
  end if;

  if app.current_dining_session_id() = p_session_id then
    return query select false, null::uuid, ds.restaurant_id, ds.branch_id;
    return;
  end if;

  raise exception 'not permitted for this session' using errcode = 'insufficient_privilege';
end;
$$;

-- ---------------------------------------------------------------------
-- place_order
--
-- p_items is [{ "item_id": uuid, "variant_id": uuid|null, "quantity": int,
--               "addon_ids": [uuid], "instructions": text|null }, ...]
-- ---------------------------------------------------------------------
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
    geo := null;
  else
    select * into geo from app.branch_allows_ordering_from(ds.branch_id, p_latitude, p_longitude, p_accuracy);
    v_verdict := geo.reason;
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
    case when geo is null then null else geo.distance_m end, v_verdict,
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

revoke all on function place_order(uuid, text, jsonb, double precision, double precision, double precision, text) from public;
grant execute on function place_order(uuid, text, jsonb, double precision, double precision, double precision, text) to anon, authenticated;

-- ---------------------------------------------------------------------
-- mark_item_served
--
-- Also implements module 12's first-served rule: if the table has no primary
-- waiter, whoever serves first becomes it — but a second waiter helping out
-- later must not displace them.
-- ---------------------------------------------------------------------
create or replace function mark_item_served(p_order_item_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, app
as $$
declare
  oi          record;
  ds          record;
  v_staff     uuid := app.current_staff_id();
  v_claimed   boolean := false;
  v_eligible  record;
begin
  if v_staff is null then
    raise exception 'staff authentication required' using errcode = 'insufficient_privilege';
  end if;

  select * into oi from order_items where id = p_order_item_id for update;
  if not found then
    raise exception 'order item not found' using errcode = 'no_data_found';
  end if;

  perform app.require_session_access(oi.session_id, 'order.mark_served');

  if oi.status = 'served' then
    return jsonb_build_object('order_item_id', oi.id, 'status', 'served', 'already', true);
  end if;
  if oi.status = 'cancelled' then
    raise exception 'a cancelled item cannot be served' using errcode = 'invalid_parameter_value';
  end if;

  update order_items
     set status = 'served', served_at = now(), served_by = v_staff
   where id = p_order_item_id;

  select * into ds from dining_sessions where id = oi.session_id for update;

  -- First-served waiter claim. The condition is the whole rule: claim only
  -- when the seat is empty.
  if ds.primary_waiter_id is null then
    update dining_sessions
       set primary_waiter_id = v_staff,
           waiter_assigned_at = now(),
           waiter_assignment_mode = 'first_served'
     where id = ds.id and primary_waiter_id is null;

    if found then
      v_claimed := true;
      insert into waiter_assignments (restaurant_id, branch_id, session_id, waiter_id,
                                      assignment_mode, assigned_by, reason)
      values (oi.restaurant_id, oi.branch_id, ds.id, v_staff, 'first_served', v_staff,
              'claimed by serving the first item');
    end if;
  end if;

  perform app.consume_stock_for_order_item(p_order_item_id);

  -- Roll the parent order up to 'served' once nothing is left outstanding.
  update orders o
     set status = 'served', served_at = now()
   where o.id = oi.order_id
     and not exists (
       select 1 from order_items x
       where x.order_id = o.id and x.status not in ('served','cancelled'));

  select * into v_eligible from app.session_billing_eligible(oi.session_id);

  insert into realtime_events (restaurant_id, branch_id, scope, scope_id, event_key,
                               subject_table, subject_id, payload)
  values
    (oi.restaurant_id, oi.branch_id, 'session', oi.session_id, 'item.served',
     'order_items', oi.id,
     jsonb_build_object('name', oi.item_name_snapshot,
                        'billing_eligible', v_eligible.eligible,
                        'outstanding_items', v_eligible.outstanding_items)),
    (oi.restaurant_id, oi.branch_id, 'branch', oi.branch_id, 'item.served',
     'order_items', oi.id, jsonb_build_object('session_id', oi.session_id));

  return jsonb_build_object(
    'order_item_id',      oi.id,
    'status',             'served',
    'claimed_table',      v_claimed,
    'billing_eligible',   v_eligible.eligible,
    'outstanding_items',  v_eligible.outstanding_items);
end;
$$;

revoke all on function mark_item_served(uuid) from public;
grant execute on function mark_item_served(uuid) to authenticated;

-- ---------------------------------------------------------------------
-- create_service_request (module 13)
-- ---------------------------------------------------------------------
create or replace function create_service_request(
  p_session_id      uuid,
  p_request_type_id uuid,
  p_note            text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, app
as $$
declare
  access    record;
  ds        record;
  rt        record;
  tbl       record;
  v_waiter  uuid;
  v_id      uuid;
  v_escalated boolean := false;
begin
  select * into access from app.require_session_access(p_session_id);
  select * into ds  from dining_sessions where id = p_session_id;

  if ds.status not in ('open','billing') then
    raise exception 'this dining session is closed' using errcode = 'invalid_parameter_value';
  end if;

  select * into rt from service_request_types
   where id = p_request_type_id and restaurant_id = ds.restaurant_id and is_active;
  if not found then
    raise exception 'unknown service request type' using errcode = 'invalid_parameter_value';
  end if;

  select * into tbl from restaurant_tables where id = ds.table_id;

  -- Collapse repeat taps: an identical open request within the reminder
  -- window is the same request, not a new one.
  select id into v_id from service_requests
   where session_id = p_session_id
     and request_type_id = p_request_type_id
     and status in ('open','acknowledged')
     and requested_at > now() - make_interval(secs => rt.reminder_after_seconds)
   limit 1;
  if v_id is not null then
    return jsonb_build_object('service_request_id', v_id, 'duplicate', true);
  end if;

  v_waiter := app.responsible_waiter_for_session(p_session_id);

  insert into service_requests (
    restaurant_id, branch_id, session_id, table_id, request_type_id,
    type_label_snapshot, note, priority, assigned_waiter_id, status
  ) values (
    ds.restaurant_id, ds.branch_id, p_session_id, ds.table_id, p_request_type_id,
    rt.label, nullif(p_note, ''), rt.priority, v_waiter,
    (case when v_waiter is null then 'escalated' else 'open' end)::app.service_request_status
  ) returning id into v_id;

  if v_waiter is not null then
    -- Exactly one recipient (module 13).
    insert into notifications (
      restaurant_id, branch_id, event_key, recipient_staff_id, title, body,
      priority, subject_table, subject_id, session_id, table_id, deep_link, dedupe_key, payload
    ) values (
      ds.restaurant_id, ds.branch_id, 'service.requested', v_waiter,
      rt.label || ' — table ' || tbl.label, nullif(p_note, ''),
      rt.priority, 'service_requests', v_id, p_session_id, ds.table_id,
      '/waiter/requests/' || v_id, 'service.requested:' || v_id,
      jsonb_build_object('table_number', tbl.label, 'request_type', rt.label)
    );
  else
    -- Nobody is on duty to take it: straight to the managers (module 13).
    v_escalated := true;
    insert into notifications (
      restaurant_id, branch_id, event_key, recipient_staff_id, title, body,
      priority, subject_table, subject_id, session_id, table_id, deep_link, dedupe_key, payload
    )
    select ds.restaurant_id, ds.branch_id, 'service.unattended', s.id,
           'Unassigned request — table ' || tbl.label,
           rt.label || ': no waiter on duty',
           1, 'service_requests', v_id, p_session_id, ds.table_id,
           '/manager/requests/' || v_id, 'service.unattended:' || v_id || ':' || s.id,
           jsonb_build_object('table_number', tbl.label, 'request_type', rt.label)
    from staff s
    where s.restaurant_id = ds.restaurant_id
      and s.role = 'manager'
      and s.is_active
      and (s.branch_id is null or s.branch_id = ds.branch_id);

    update service_requests set escalated_at = now() where id = v_id;
  end if;

  insert into realtime_events (restaurant_id, branch_id, scope, scope_id, event_key,
                               subject_table, subject_id, payload)
  values (ds.restaurant_id, ds.branch_id, 'session', p_session_id, 'service.requested',
          'service_requests', v_id,
          jsonb_build_object('label', rt.label, 'status',
                             case when v_waiter is null then 'escalated' else 'open' end));

  return jsonb_build_object(
    'service_request_id', v_id,
    'assigned_waiter_id', v_waiter,
    'escalated',          v_escalated,
    'duplicate',          false);
end;
$$;

revoke all on function create_service_request(uuid, uuid, text) from public;
grant execute on function create_service_request(uuid, uuid, text) to anon, authenticated;
