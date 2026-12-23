-- =====================================================================
-- 0024_rpc_operations.sql
-- Session lifecycle, duty management, kitchen transitions, service request
-- handling, discounts, table transfer and merge, and table release.
-- Modules: 2, 9, 11, 12, 13, 16, 18, 19, 39, 47
-- =====================================================================

-- ---------------------------------------------------------------------
-- open_table_session (module 2)
--
-- Called when a guest scans a table QR. Joins the live session if one
-- exists — two friends at the same table share a bill, they do not open two
-- sessions — and otherwise opens one. Returns a bearer token the customer
-- app presents on later calls; only its hash is stored.
-- ---------------------------------------------------------------------
create or replace function open_table_session(
  p_public_code text,
  p_guest_count smallint default null
)
returns jsonb
language plpgsql
security definer
-- pgcrypto (gen_random_bytes / digest) lives in the `extensions` schema on
-- Supabase, not in `public`. Without `extensions` on the path this function
-- raises "function digest(text, unknown) does not exist" — at CREATE time for
-- a `language sql` function, and only at RUN time for plpgsql, which is worse:
-- it would first fail on a real guest's QR scan. A schema that does not exist
-- is silently ignored in a search_path, so this is a no-op under PGlite,
-- where pgcrypto sits in public.
set search_path = public, app, extensions
as $$
declare
  qr        record;
  tbl       record;
  br        record;
  r         record;
  ds        record;
  v_token   text;
  v_code    text;
  v_joined  boolean := false;
begin
  select q.*, t.label, t.branch_id as tbranch
    into qr
  from table_qr_codes q
  join restaurant_tables t on t.id = q.table_id
  where q.public_code = p_public_code and q.is_active and t.is_active;

  if not found then
    raise exception 'this QR code is not active'
      using errcode = 'no_data_found', hint = 'qr_inactive';
  end if;

  select * into tbl from restaurant_tables where id = qr.table_id for update;
  select * into br  from branches    where id = qr.branch_id;
  select * into r   from restaurants where id = qr.restaurant_id;

  if not r.is_active then
    raise exception 'this restaurant is not currently active'
      using errcode = 'insufficient_privilege', hint = 'restaurant_inactive';
  end if;

  -- Scan analytics (module 3). Recorded before any session decision so a
  -- blocked scan still shows up in the numbers.
  update table_qr_codes
     set scan_count = scan_count + 1, last_scanned_at = now()
   where id = qr.id;

  select * into ds from dining_sessions
   where table_id = qr.table_id and status in ('open','billing','settled')
   limit 1;

  if found then
    v_joined := true;
  else
    v_code := translate(encode(gen_random_bytes(12), 'base64'), '+/=', '-_');
    insert into dining_sessions (
      restaurant_id, branch_id, table_id, session_code, status, guest_count,
      primary_waiter_id, waiter_assignment_mode, opened_via
    ) values (
      qr.restaurant_id, qr.branch_id, qr.table_id, v_code, 'open', p_guest_count,
      tbl.default_waiter_id,
      case when tbl.default_waiter_id is not null then 'manual' else 'unassigned' end,
      'qr_scan'
    ) returning * into ds;

    update restaurant_tables
       set current_session_id = ds.id, state = 'occupied'
     where id = qr.table_id;

    if tbl.default_waiter_id is not null then
      insert into waiter_assignments (restaurant_id, branch_id, session_id, waiter_id,
                                      assignment_mode, reason)
      values (qr.restaurant_id, qr.branch_id, ds.id, tbl.default_waiter_id, 'manual',
              'table default waiter');
    end if;
  end if;

  insert into qr_scan_events (restaurant_id, branch_id, qr_code_id, table_id, session_id)
  values (qr.restaurant_id, qr.branch_id, qr.id, qr.table_id, ds.id);

  -- Rotate the device token on every scan: a stale token from a previous
  -- party at this table stops working the moment the next guest scans.
  v_token := translate(encode(gen_random_bytes(32), 'base64'), '+/=', '-_');
  update dining_sessions
     set customer_token_hash = digest(v_token, 'sha256'),
         customer_token_issued_at = now(),
         guest_count = coalesce(dining_sessions.guest_count, p_guest_count)
   where id = ds.id;

  return jsonb_build_object(
    'session_id',       ds.id,
    'session_token',    v_token,          -- returned once; only the hash is stored
    'joined_existing',  v_joined,
    'session_status',   ds.status,
    'restaurant', jsonb_build_object(
      'id', r.id, 'name', r.name, 'slug', r.slug, 'logo_url', r.logo_url,
      'brand_primary', r.brand_primary, 'brand_accent', r.brand_accent,
      'menu_theme_key', r.menu_theme_key, 'welcome_message', r.welcome_message,
      'default_locale', r.default_locale),
    'branch', jsonb_build_object(
      'id', br.id, 'name', br.name,
      'geofence_enabled', br.geofence_enabled,
      'geofence_radius_m', br.geofence_radius_m,
      'latitude', br.latitude, 'longitude', br.longitude,
      'ordering_paused', br.ordering_paused,
      'announcement', br.customer_announcement,
      'google_review_enabled', br.google_review_enabled),
    'table', jsonb_build_object(
      'id', tbl.id, 'label', tbl.label, 'ordering_disabled', tbl.ordering_disabled)
  );
end;
$$;

revoke all on function open_table_session(text, smallint) from public;
grant execute on function open_table_session(text, smallint) to anon, authenticated;

-- Verify a presented token against the stored hash. The API calls this
-- before minting the short-lived JWT whose dining_session_id claim the RLS
-- policies read.
create or replace function app.verify_session_token(p_session_id uuid, p_token text)
returns boolean
language sql
stable
security definer
-- pgcrypto (gen_random_bytes / digest) lives in the `extensions` schema on
-- Supabase, not in `public`. Without `extensions` on the path this function
-- raises "function digest(text, unknown) does not exist" — at CREATE time for
-- a `language sql` function, and only at RUN time for plpgsql, which is worse:
-- it would first fail on a real guest's QR scan. A schema that does not exist
-- is silently ignored in a search_path, so this is a no-op under PGlite,
-- where pgcrypto sits in public.
set search_path = public, app, extensions
as $$
  select exists (
    select 1 from dining_sessions d
    where d.id = p_session_id
      and d.status in ('open','billing','settled')
      and d.customer_token_hash is not null
      and d.customer_token_hash = digest(p_token, 'sha256')
  );
$$;

-- ---------------------------------------------------------------------
-- set_duty_status (module 11)
--
-- Going off duty while holding live tables or open requests requires a
-- named successor. The system does not silently orphan a table.
-- ---------------------------------------------------------------------
create or replace function set_duty_status(
  p_on_duty             boolean,
  p_handover_to_staff_id uuid default null,
  p_note                text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, app
as $$
declare
  me            record;
  v_staff       uuid := app.current_staff_id();
  v_tables      integer;
  v_requests    integer;
  v_duty        uuid;
  v_handed      integer := 0;
begin
  if v_staff is null then
    raise exception 'staff authentication required' using errcode = 'insufficient_privilege';
  end if;

  select * into me from staff where id = v_staff for update;

  if p_on_duty then
    if me.is_on_duty then
      return jsonb_build_object('is_on_duty', true, 'already', true,
                                'duty_session_id', me.current_duty_session_id);
    end if;

    insert into staff_duty_sessions (restaurant_id, branch_id, staff_id, opening_note)
    values (me.restaurant_id,
            coalesce(me.branch_id,
                     (select id from branches where restaurant_id = me.restaurant_id and is_primary)),
            v_staff, nullif(p_note, ''))
    returning id into v_duty;

    update staff
       set is_on_duty = true, duty_started_at = now(), current_duty_session_id = v_duty
     where id = v_staff;

    return jsonb_build_object('is_on_duty', true, 'duty_session_id', v_duty, 'already', false);
  end if;

  if not me.is_on_duty then
    return jsonb_build_object('is_on_duty', false, 'already', true);
  end if;

  select count(*) into v_tables from dining_sessions
   where primary_waiter_id = v_staff and status in ('open','billing');
  select count(*) into v_requests from service_requests
   where assigned_waiter_id = v_staff and status in ('open','acknowledged');

  if (v_tables > 0 or v_requests > 0) and p_handover_to_staff_id is null then
    raise exception 'you still hold % table(s) and % open request(s); name a waiter to hand over to',
      v_tables, v_requests
      using errcode = 'invalid_parameter_value', hint = 'handover_required';
  end if;

  if p_handover_to_staff_id is not null then
    if not exists (
      select 1 from staff s
      where s.id = p_handover_to_staff_id
        and s.restaurant_id = me.restaurant_id
        and s.branch_id is not distinct from me.branch_id
        and s.role = 'waiter'
        and s.is_active
        and s.is_on_duty
        and s.id <> v_staff
    ) then
      raise exception 'the chosen waiter is not on duty in this branch'
        using errcode = 'invalid_parameter_value', hint = 'handover_target_unavailable';
    end if;

    insert into waiter_assignments (restaurant_id, branch_id, session_id, waiter_id,
                                    previous_waiter_id, assignment_mode, assigned_by, reason)
    select d.restaurant_id, d.branch_id, d.id, p_handover_to_staff_id, v_staff,
           'handover', v_staff, coalesce(nullif(p_note, ''), 'end of duty handover')
    from dining_sessions d
    where d.primary_waiter_id = v_staff and d.status in ('open','billing');

    update dining_sessions
       set primary_waiter_id = p_handover_to_staff_id,
           waiter_assigned_at = now(),
           waiter_assignment_mode = 'manual'
     where primary_waiter_id = v_staff and status in ('open','billing');
    get diagnostics v_handed = row_count;

    update service_requests
       set assigned_waiter_id = p_handover_to_staff_id
     where assigned_waiter_id = v_staff and status in ('open','acknowledged');

    update table_cleaning_tasks
       set assigned_waiter_id = p_handover_to_staff_id
     where assigned_waiter_id = v_staff and status in ('pending','in_progress');
  end if;

  update staff_duty_sessions
     set ended_at = now(), ended_by = v_staff,
         end_reason = case when p_handover_to_staff_id is not null then 'handover' else 'self' end,
         handover_to_staff_id = p_handover_to_staff_id,
         handover_notes = nullif(p_note, '')
   where id = me.current_duty_session_id;

  update staff
     set is_on_duty = false, duty_started_at = null, current_duty_session_id = null
   where id = v_staff;

  return jsonb_build_object(
    'is_on_duty',        false,
    'tables_handed_over', v_handed,
    'handover_to',       p_handover_to_staff_id,
    'already',           false);
end;
$$;

revoke all on function set_duty_status(boolean, uuid, text) from public;
grant execute on function set_duty_status(boolean, uuid, text) to authenticated;

-- ---------------------------------------------------------------------
-- update_kitchen_item_status (module 9)
-- ---------------------------------------------------------------------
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

  update order_items set
    status       = v_next,
    accepted_at  = case when v_next = 'accepted'  then now() else accepted_at  end,
    preparing_at = case when v_next = 'preparing' then now() else preparing_at end,
    ready_at     = case when v_next = 'ready'     then now() else ready_at     end
  where id = p_order_item_id;

  update orders o set
    status       = v_next::text::app.order_status,
    accepted_at  = case when v_next = 'accepted'  and o.accepted_at  is null then now() else o.accepted_at  end,
    preparing_at = case when v_next = 'preparing' and o.preparing_at is null then now() else o.preparing_at end,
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

-- ---------------------------------------------------------------------
-- resolve_service_request (modules 13, 15)
-- ---------------------------------------------------------------------
create or replace function resolve_service_request(
  p_request_id uuid,
  p_action     text            -- 'acknowledge' | 'complete' | 'cancel'
)
returns jsonb
language plpgsql
security definer
set search_path = public, app
as $$
declare
  sr      record;
  v_staff uuid := app.current_staff_id();
begin
  if v_staff is null then
    raise exception 'staff authentication required' using errcode = 'insufficient_privilege';
  end if;
  if p_action not in ('acknowledge','complete','cancel') then
    raise exception 'unknown action %', p_action using errcode = 'invalid_parameter_value';
  end if;

  select * into sr from service_requests where id = p_request_id for update;
  if not found then
    raise exception 'service request not found' using errcode = 'no_data_found';
  end if;

  if not app.staff_in_branch(sr.branch_id) then
    raise exception 'not permitted for this branch' using errcode = 'insufficient_privilege';
  end if;

  -- The request is yours, it was escalated to you, or you supervise.
  if sr.assigned_waiter_id is distinct from v_staff
     and sr.escalated_to_id is distinct from v_staff
     and not app.staff_can('ops.resolve_complaints')
     and not app.staff_can('table.assign_waiter') then
    raise exception 'this request is assigned to another waiter'
      using errcode = 'insufficient_privilege', hint = 'not_your_request';
  end if;

  if p_action = 'acknowledge' then
    if sr.acknowledged_at is not null then
      return jsonb_build_object('service_request_id', sr.id, 'status', sr.status, 'already', true);
    end if;
    update service_requests
       set status = 'acknowledged', acknowledged_at = now(), acknowledged_by = v_staff
     where id = p_request_id;
    -- Stop the reminder cycle (module 15).
    update notifications
       set acknowledged_at = now()
     where subject_table = 'service_requests' and subject_id = p_request_id
       and acknowledged_at is null;
  elsif p_action = 'complete' then
    if sr.status = 'completed' then
      return jsonb_build_object('service_request_id', sr.id, 'status', 'completed', 'already', true);
    end if;
    update service_requests
       set status = 'completed',
           acknowledged_at = coalesce(acknowledged_at, now()),
           acknowledged_by = coalesce(acknowledged_by, v_staff),
           completed_at = now(), completed_by = v_staff
     where id = p_request_id;
    update notifications
       set acknowledged_at = coalesce(acknowledged_at, now()), dismissed_at = now()
     where subject_table = 'service_requests' and subject_id = p_request_id;
  else
    update service_requests
       set status = 'cancelled', cancelled_at = now()
     where id = p_request_id;
  end if;

  insert into realtime_events (restaurant_id, branch_id, scope, scope_id, event_key,
                               subject_table, subject_id, payload)
  values (sr.restaurant_id, sr.branch_id, 'session', sr.session_id,
          'service.' || p_action, 'service_requests', sr.id,
          jsonb_build_object('label', sr.type_label_snapshot));

  return jsonb_build_object('service_request_id', sr.id, 'action', p_action, 'already', false);
end;
$$;

revoke all on function resolve_service_request(uuid, text) from public;
grant execute on function resolve_service_request(uuid, text) to authenticated;

-- ---------------------------------------------------------------------
-- apply_bill_discount (modules 39, 47)
--
-- Enforces the applier's ceiling. Over the limit, the discount is not
-- applied: an approval request is raised and the caller is told so.
-- ---------------------------------------------------------------------
create or replace function apply_bill_discount(
  p_invoice_id  uuid,
  p_kind        text,           -- 'percent' | 'flat'
  p_value       bigint,         -- basis points for percent, paise for flat
  p_reason      text
)
returns jsonb
language plpgsql
security definer
set search_path = public, app
as $$
declare
  inv       record;
  me        record;
  v_staff   uuid := app.current_staff_id();
  v_amount  bigint;
  v_approval uuid;
  v_discount uuid;
begin
  if v_staff is null then
    raise exception 'staff authentication required' using errcode = 'insufficient_privilege';
  end if;
  if p_kind not in ('percent','flat') then
    raise exception 'discount kind must be percent or flat' using errcode = 'invalid_parameter_value';
  end if;
  if p_reason is null or length(trim(p_reason)) < 3 then
    raise exception 'a reason is required for every discount'
      using errcode = 'invalid_parameter_value', hint = 'reason_required';
  end if;
  if p_value <= 0 then
    raise exception 'discount value must be positive' using errcode = 'invalid_parameter_value';
  end if;

  select * into inv from invoices where id = p_invoice_id for update;
  if not found then
    raise exception 'invoice not found' using errcode = 'no_data_found';
  end if;

  perform app.require_session_access(inv.session_id, 'bill.discount');

  if inv.status not in ('issued','partially_paid','reopened','draft') then
    raise exception 'invoice is % and cannot be discounted', inv.status
      using errcode = 'invalid_parameter_value';
  end if;

  select * into me from staff where id = v_staff;

  v_amount := case
    when p_kind = 'percent' then ((inv.taxable_paise + inv.tax_paise) * p_value) / 10000
    else p_value
  end;

  if v_amount > (inv.taxable_paise + inv.tax_paise) then
    raise exception 'a discount of % paise exceeds the billed amount', v_amount
      using errcode = 'invalid_parameter_value';
  end if;

  -- Ceiling check. An owner has no ceiling; anyone else needs one to have
  -- been set at all, and must stay inside both the percentage and the
  -- absolute cap where each is configured.
  if me.role <> 'owner' then
    if (me.max_discount_bp is null and me.max_discount_paise is null)
       or (me.max_discount_bp is not null and p_kind = 'percent' and p_value > me.max_discount_bp)
       or (me.max_discount_paise is not null and v_amount > me.max_discount_paise)
    then
      insert into approval_requests (
        restaurant_id, branch_id, request_type, requested_by, reason,
        subject_table, subject_id, amount_paise, proposed_value
      ) values (
        inv.restaurant_id, inv.branch_id, 'discount_over_limit', v_staff, trim(p_reason),
        'invoices', p_invoice_id, v_amount,
        jsonb_build_object('kind', p_kind, 'value', p_value, 'amount_paise', v_amount)
      ) returning id into v_approval;

      insert into notifications (
        restaurant_id, branch_id, event_key, recipient_staff_id, title, body,
        priority, subject_table, subject_id, deep_link, dedupe_key, payload
      )
      select inv.restaurant_id, inv.branch_id, 'approval.requested', s.id,
             'Discount approval — ' || inv.invoice_number,
             '₹' || to_char(v_amount / 100.0, 'FM9999999990.00') || ' · ' || trim(p_reason),
             1, 'approval_requests', v_approval,
             '/owner/approvals/' || v_approval, 'approval.requested:' || v_approval || ':' || s.id,
             jsonb_build_object('request_type', 'discount_over_limit',
                                'amount', to_char(v_amount / 100.0, 'FM9999999990.00'),
                                'staff_name', me.full_name)
      from staff s
      where s.restaurant_id = inv.restaurant_id and s.role = 'owner' and s.is_active;

      return jsonb_build_object(
        'applied',             false,
        'approval_request_id', v_approval,
        'amount_paise',        v_amount,
        'reason',              'exceeds your discount limit; sent to the owner for approval');
    end if;
  end if;

  insert into invoice_discounts (
    restaurant_id, branch_id, invoice_id, kind, percent_bp, amount_paise,
    reason, applied_by
  ) values (
    inv.restaurant_id, inv.branch_id, p_invoice_id, p_kind,
    case when p_kind = 'percent' then p_value::integer else null end,
    v_amount, trim(p_reason), v_staff
  ) returning id into v_discount;

  perform app.recalculate_invoice(p_invoice_id);
  select * into inv from invoices where id = p_invoice_id;

  -- Any live payment request is now for the wrong amount (module 40).
  update payments
     set status = 'cancelled', cancelled_at = now(), superseded_at = now()
   where invoice_id = p_invoice_id and status in ('requested','awaiting_verification');

  insert into realtime_events (restaurant_id, branch_id, scope, scope_id, event_key,
                               subject_table, subject_id, payload)
  values (inv.restaurant_id, inv.branch_id, 'session', inv.session_id, 'invoice.discounted',
          'invoices', p_invoice_id,
          jsonb_build_object('amount_paise', v_amount, 'total_paise', inv.total_paise));

  return jsonb_build_object(
    'applied',       true,
    'discount_id',   v_discount,
    'amount_paise',  v_amount,
    'total_paise',   inv.total_paise,
    'balance_paise', inv.balance_paise);
end;
$$;

revoke all on function apply_bill_discount(uuid, text, bigint, text) from public;
grant execute on function apply_bill_discount(uuid, text, bigint, text) to authenticated;

-- ---------------------------------------------------------------------
-- transfer_table (module 18)
--
-- The session moves; the orders, statuses, requests and bill go with it,
-- because they reference the session and not the table.
-- ---------------------------------------------------------------------
create or replace function transfer_table(
  p_session_id   uuid,
  p_to_table_id  uuid,
  p_reason       text default null,
  p_waiter_follows boolean default true
)
returns jsonb
language plpgsql
security definer
set search_path = public, app
as $$
declare
  ds        record;
  from_t    record;
  to_t      record;
  v_staff   uuid := app.current_staff_id();
  v_waiter  uuid;
begin
  if v_staff is null then
    raise exception 'staff authentication required' using errcode = 'insufficient_privilege';
  end if;
  perform app.require_session_access(p_session_id, 'table.transfer');

  select * into ds from dining_sessions where id = p_session_id for update;
  if ds.status not in ('open','billing') then
    raise exception 'a % session cannot be transferred', ds.status
      using errcode = 'invalid_parameter_value';
  end if;
  if ds.table_id = p_to_table_id then
    raise exception 'the session is already at that table' using errcode = 'invalid_parameter_value';
  end if;

  select * into from_t from restaurant_tables where id = ds.table_id for update;
  select * into to_t   from restaurant_tables where id = p_to_table_id for update;

  if not found or to_t.branch_id <> ds.branch_id then
    raise exception 'the destination table is not in this branch' using errcode = 'invalid_parameter_value';
  end if;
  if to_t.current_session_id is not null then
    raise exception 'table % is occupied', to_t.label
      using errcode = 'invalid_parameter_value', hint = 'destination_occupied';
  end if;
  if not to_t.is_active then
    raise exception 'table % is not in service', to_t.label using errcode = 'invalid_parameter_value';
  end if;

  v_waiter := case
    when p_waiter_follows then ds.primary_waiter_id
    else coalesce(to_t.default_waiter_id, ds.primary_waiter_id)
  end;

  update dining_sessions
     set table_id = p_to_table_id,
         primary_waiter_id = v_waiter,
         waiter_assigned_at = case when v_waiter is distinct from ds.primary_waiter_id
                                   then now() else waiter_assigned_at end
   where id = p_session_id;

  -- Everything that names a table follows the guests.
  update orders           set table_id = p_to_table_id where session_id = p_session_id;
  update service_requests set table_id = p_to_table_id,
                             assigned_waiter_id = coalesce(v_waiter, assigned_waiter_id)
   where session_id = p_session_id and status in ('open','acknowledged');
  update notifications    set table_id = p_to_table_id,
                             recipient_staff_id = coalesce(v_waiter, recipient_staff_id)
   where session_id = p_session_id and acknowledged_at is null;

  update restaurant_tables
     set current_session_id = p_session_id,
         state = (case when ds.status = 'billing' then 'billing_pending'
                       else 'occupied' end)::app.table_state
   where id = p_to_table_id;

  -- The vacated table needs cleaning before it is offered again (module 18).
  update restaurant_tables
     set current_session_id = null, state = 'cleaning_required'
   where id = from_t.id;

  insert into table_cleaning_tasks (restaurant_id, branch_id, table_id, session_id, assigned_waiter_id)
  values (ds.restaurant_id, ds.branch_id, from_t.id, p_session_id, v_waiter);

  if v_waiter is not distinct from ds.primary_waiter_id then
    null;
  else
    insert into waiter_assignments (restaurant_id, branch_id, session_id, waiter_id,
                                    previous_waiter_id, assignment_mode, assigned_by, reason)
    values (ds.restaurant_id, ds.branch_id, p_session_id, v_waiter, ds.primary_waiter_id,
            'manual', v_staff, coalesce(p_reason, 'table transfer'));
  end if;

  insert into table_transfers (
    restaurant_id, branch_id, session_id, from_table_id, to_table_id,
    waiter_followed, new_waiter_id, transferred_by, reason
  ) values (
    ds.restaurant_id, ds.branch_id, p_session_id, from_t.id, p_to_table_id,
    p_waiter_follows, v_waiter, v_staff, p_reason
  );

  insert into realtime_events (restaurant_id, branch_id, scope, scope_id, event_key,
                               subject_table, subject_id, payload)
  values
    (ds.restaurant_id, ds.branch_id, 'session', p_session_id, 'table.transferred',
     'dining_sessions', p_session_id,
     jsonb_build_object('from_table', from_t.label, 'to_table', to_t.label)),
    (ds.restaurant_id, ds.branch_id, 'branch', ds.branch_id, 'table.transferred',
     'dining_sessions', p_session_id,
     jsonb_build_object('from_table', from_t.label, 'to_table', to_t.label));

  return jsonb_build_object(
    'session_id', p_session_id,
    'from_table', from_t.label,
    'to_table',   to_t.label,
    'waiter_id',  v_waiter);
end;
$$;

revoke all on function transfer_table(uuid, uuid, text, boolean) from public;
grant execute on function transfer_table(uuid, uuid, text, boolean) to authenticated;

-- ---------------------------------------------------------------------
-- merge_sessions / unmerge_session (module 19)
-- ---------------------------------------------------------------------
create or replace function merge_sessions(
  p_session_ids uuid[],
  p_reason      text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, app
as $$
declare
  v_staff   uuid := app.current_staff_id();
  v_primary uuid := p_session_ids[1];
  ds        record;
  v_group   uuid;
  v_count   integer;
begin
  if v_staff is null then
    raise exception 'staff authentication required' using errcode = 'insufficient_privilege';
  end if;
  if array_length(p_session_ids, 1) < 2 then
    raise exception 'merging needs at least two sessions' using errcode = 'invalid_parameter_value';
  end if;

  perform app.require_session_access(v_primary, 'table.merge');
  select * into ds from dining_sessions where id = v_primary;

  -- All sessions must be live, in the same branch, and not already merged
  -- elsewhere. Checked as a set so a partial merge is impossible.
  select count(*) into v_count
  from dining_sessions d
  where d.id = any (p_session_ids)
    and d.branch_id = ds.branch_id
    and d.status in ('open','billing')
    and d.session_group_id is null;

  if v_count <> array_length(p_session_ids, 1) then
    raise exception 'every table must be occupied, in this branch and not already merged'
      using errcode = 'invalid_parameter_value', hint = 'merge_preconditions';
  end if;

  if exists (select 1 from invoices
              where session_id = any (p_session_ids)
                and status in ('issued','partially_paid','paid','reopened')) then
    raise exception 'a bill has already been issued for one of these tables'
      using errcode = 'invalid_parameter_value', hint = 'already_billed';
  end if;

  insert into dining_session_groups (restaurant_id, branch_id, primary_session_id, merged_by, reason,
                                     label)
  values (ds.restaurant_id, ds.branch_id, v_primary, v_staff, p_reason,
          (select string_agg(t.label, ' + ' order by t.label)
             from dining_sessions d join restaurant_tables t on t.id = d.table_id
            where d.id = any (p_session_ids)))
  returning id into v_group;

  update dining_sessions set session_group_id = v_group where id = any (p_session_ids);

  insert into realtime_events (restaurant_id, branch_id, scope, scope_id, event_key,
                               subject_table, subject_id, payload)
  select ds.restaurant_id, ds.branch_id, 'session', d.id, 'tables.merged',
         'dining_session_groups', v_group,
         jsonb_build_object('group_id', v_group, 'session_count', array_length(p_session_ids, 1))
  from dining_sessions d where d.id = any (p_session_ids);

  return jsonb_build_object('session_group_id', v_group, 'primary_session_id', v_primary,
                            'session_count', array_length(p_session_ids, 1));
end;
$$;

revoke all on function merge_sessions(uuid[], text) from public;
grant execute on function merge_sessions(uuid[], text) to authenticated;

create or replace function unmerge_session_group(p_group_id uuid, p_reason text default null)
returns jsonb
language plpgsql
security definer
set search_path = public, app
as $$
declare
  g       record;
  v_staff uuid := app.current_staff_id();
  v_count integer;
begin
  select * into g from dining_session_groups where id = p_group_id for update;
  if not found then
    raise exception 'merge group not found' using errcode = 'no_data_found';
  end if;
  if not app.staff_can_in_branch('table.merge', g.branch_id) then
    raise exception 'not permitted' using errcode = 'insufficient_privilege';
  end if;

  if exists (select 1 from invoices
              where session_group_id = p_group_id
                and status in ('issued','partially_paid','paid','reopened')) then
    raise exception 'the consolidated bill has already been issued; void it before unmerging'
      using errcode = 'invalid_parameter_value', hint = 'consolidated_bill_issued';
  end if;

  update dining_sessions set session_group_id = null where session_group_id = p_group_id;
  get diagnostics v_count = row_count;

  update dining_session_groups
     set unmerged_by = v_staff, unmerged_at = now(),
         reason = coalesce(reason || ' / unmerged: ' || p_reason, reason)
   where id = p_group_id;

  return jsonb_build_object('session_group_id', p_group_id, 'sessions_released', v_count);
end;
$$;

revoke all on function unmerge_session_group(uuid, text) from public;
grant execute on function unmerge_session_group(uuid, text) to authenticated;

-- ---------------------------------------------------------------------
-- complete_table_cleaning (module 16) — closes the session and releases the
-- table for the next guests.
-- ---------------------------------------------------------------------
create or replace function complete_table_cleaning(p_task_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, app
as $$
declare
  ct      record;
  v_staff uuid := app.current_staff_id();
begin
  if v_staff is null then
    raise exception 'staff authentication required' using errcode = 'insufficient_privilege';
  end if;

  select * into ct from table_cleaning_tasks where id = p_task_id for update;
  if not found then
    raise exception 'cleaning task not found' using errcode = 'no_data_found';
  end if;
  if not app.staff_in_branch(ct.branch_id) then
    raise exception 'not permitted for this branch' using errcode = 'insufficient_privilege';
  end if;
  if ct.status = 'completed' then
    return jsonb_build_object('task_id', ct.id, 'already', true);
  end if;

  update table_cleaning_tasks
     set status = 'completed', completed_at = now(), completed_by = v_staff,
         acknowledged_at = coalesce(acknowledged_at, now())
   where id = p_task_id;

  -- Close the session only once it is actually settled; a walkout is closed
  -- deliberately by a manager, not implicitly by wiping down the table.
  if ct.session_id is not null then
    update dining_sessions
       set status = 'closed', closed_at = now(), closed_by = v_staff
     where id = ct.session_id and status = 'settled';
  end if;

  update restaurant_tables
     set state = 'available', current_session_id = null
   where id = ct.table_id
     and not exists (
       select 1 from dining_sessions d
       where d.table_id = restaurant_tables.id and d.status in ('open','billing','settled'));

  insert into realtime_events (restaurant_id, branch_id, scope, scope_id, event_key,
                               subject_table, subject_id, payload)
  values (ct.restaurant_id, ct.branch_id, 'branch', ct.branch_id, 'table.available',
          'restaurant_tables', ct.table_id, jsonb_build_object('task_id', ct.id));

  return jsonb_build_object('task_id', ct.id, 'table_id', ct.table_id, 'already', false);
end;
$$;

revoke all on function complete_table_cleaning(uuid) from public;
grant execute on function complete_table_cleaning(uuid) to authenticated;
