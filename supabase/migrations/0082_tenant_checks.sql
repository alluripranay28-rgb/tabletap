-- 0082_tenant_checks.sql
--
-- Eleven SECURITY DEFINER functions took an id from their caller and acted on
-- it without ever asking whether it was the caller's to name.
--
-- 0080 and 0081 were grant and placement fixes. This one is different in kind
-- and no grant can replace it: every function below is called by the staff UI
-- and legitimately needs its `authenticated` grant. What was missing is a
-- check inside the body.
--
-- Two facts make this a tenant boundary and not a tidiness problem:
--
--   * SECURITY DEFINER bypasses RLS. RLS is the real boundary for table
--     access in this schema, but these functions run as the owner, so the
--     policies that would have stopped the write never run. Whatever
--     authorisation there is has to be written out in the body -- which
--     record_purchase's own comment already says, two lines above the test it
--     then fails to apply to its other two arguments.
--
--   * There is no composite (restaurant_id, branch_id) foreign key anywhere
--     in this schema. Both columns reference their parents independently, so
--     Postgres accepts a row whose restaurant_id is one tenant's and whose
--     branch_id, table_id or supplier_id belongs to another. Several of these
--     functions build exactly that row: they stamp the caller's own
--     restaurant_id onto a record that otherwise points at a stranger.
--
-- The fix is the same existence test throughout -- the one these functions
-- already make for whichever argument somebody remembered -- raising with
-- errcode 'insufficient_privilege' when the id is not the caller's. Nothing
-- below changes a signature or a return type, so `create or replace` keeps
-- every grant exactly as 0080 and the original migrations left it. No GRANT
-- or REVOKE appears in this file by design.
--
-- What each one allowed, worst first:
--
--  1. queue_print_job        - any payload printed at another restaurant's
--                              counter: forged bills, forged KOTs.
--  2. register_print_agent   - a print_agents row on another tenant's branch,
--                              returning a live API key for it.
--  3. seat_from_waitlist     - another restaurant's table marked occupied and
--                              given a session; the next guest to scan that
--                              QR code joins it, orders onto it, pays for it.
--  4. seat_reservation       - the same, by way of a booking.
--  5. create_reservation     - a booking in another branch's diary, and its
--                              clash check leaked the guest_name and time of
--                              whoever already held the table.
--  6. join_waitlist          - a party inserted into another branch's queue.
--  7. record_purchase        - another branch's inventory and cost figures,
--                              and a purchase booked to a stranger's supplier.
--  8. record_wastage         - another branch's wastage and stock movements.
--  9. award_loyalty_points   - no caller authorisation of any kind: any
--                              invoice read, and an `earn` row written into
--                              that restaurant's loyalty ledger.
-- 10. suggest_upsell         - another restaurant's menu and the co-occurrence
--                              counts behind it.
-- 11. record_expense         - an expense booked against a stranger's supplier.
--
-- And two smaller ones in the split-bill pair, fixed here because they are
-- the same mistake in miniature: split_invoice accepted an invoice_line_id
-- that was not on the invoice, and clear_invoice_splits ran its paid-split
-- pre-check before the tenant-scoped delete, answering one bit about a bill
-- that was not the caller's.
--
-- app.staff_can() is the trap all of these fell into. It checks a permission
-- and carries no tenant binding whatsoever; app.staff_in_branch(),
-- app.tenant_scope() and app.require_session_access() are the ones that bind.
-- A function that calls staff_can() and then trusts an id argument has
-- checked that the caller is *somebody's* manager, not that they are this
-- restaurant's.

-- --------------------------------------------------------------------
-- register_print_agent
-- --------------------------------------------------------------------
create or replace function public.register_print_agent(
  p_branch_id uuid,
  p_name      text,
  p_platform  text
) returns jsonb
language plpgsql
security definer
set search_path to 'public', 'app', 'extensions'
as $function$
declare cs record; v_key text; v_id uuid;
begin
  select * into cs from app.current_staff();
  if cs.staff_id is null or not app.staff_can('config.printers') then
    raise exception 'you are not allowed to set up printers'
      using errcode = 'insufficient_privilege';
  end if;

  -- The branch has to be the caller's own. There is no composite
  -- (restaurant_id, branch_id) key anywhere in this schema, so nothing below
  -- would object to a row stamped with this restaurant and another's branch.
  if not exists (select 1 from branches
                  where id = p_branch_id and restaurant_id = cs.restaurant_id) then
    raise exception 'that branch is not yours' using errcode = 'insufficient_privilege';
  end if;

  if coalesce(btrim(p_name), '') = '' then
    raise exception 'the agent needs a name' using errcode = 'invalid_parameter_value';
  end if;

  v_key := 'tta_' || translate(encode(gen_random_bytes(24), 'base64'), '+/=', '-_');

  insert into print_agents (restaurant_id, branch_id, name, platform,
                            api_key_hash, api_key_prefix, status)
  values (cs.restaurant_id, p_branch_id, btrim(p_name), p_platform,
          digest(v_key, 'sha256'),
          -- Enough of the key to tell two agents apart in a list, and not
          -- enough to be one.
          left(v_key, 12), 'offline')
  returning id into v_id;

  return jsonb_build_object('agent_id', v_id, 'api_key', v_key);  -- the key, once
end;
$function$;

-- --------------------------------------------------------------------
-- queue_print_job
-- --------------------------------------------------------------------
create or replace function public.queue_print_job(
  p_branch_id     uuid,
  p_document_kind text,
  p_payload       text,
  p_subject_table text default null,
  p_subject_id    uuid default null,
  p_category_id   uuid default null,
  p_is_reprint    boolean default false
) returns jsonb
language plpgsql
security definer
set search_path to 'public', 'app', 'extensions'
as $function$
declare cs record; v_printer uuid; v_job uuid; pr record;
begin
  select * into cs from app.current_staff();
  if cs.staff_id is null then
    raise exception 'staff authentication required' using errcode = 'insufficient_privilege';
  end if;

  -- app.printer_for resolves the printer from p_branch_id alone, and the
  -- insert below then stamps the job with the caller's restaurant_id while
  -- copying that branch's printer_id and agent_id. Unchecked, staff of one
  -- restaurant can have any payload they like printed at another's counter,
  -- on its own paper, as a bill or a KOT.
  if not exists (select 1 from branches
                  where id = p_branch_id and restaurant_id = cs.restaurant_id) then
    raise exception 'that branch is not yours' using errcode = 'insufficient_privilege';
  end if;

  v_printer := app.printer_for(p_branch_id, p_document_kind, p_category_id);
  if v_printer is null then
    -- Said rather than queued into nowhere: a job with no printer would sit
    -- in the table for ever looking like a backlog.
    return jsonb_build_object('queued', false,
      'reason', 'No printer is set up for that here.');
  end if;
  select * into pr from printers where id = v_printer;

  insert into print_jobs (restaurant_id, branch_id, printer_id, agent_id, document_kind,
                          subject_table, subject_id, payload, payload_format, copies,
                          status, requested_by, is_reprint)
  values (cs.restaurant_id, p_branch_id, v_printer, pr.agent_id, p_document_kind,
          p_subject_table, p_subject_id, convert_to(p_payload, 'UTF8'), pr.technology,
          pr.copies, 'queued', cs.staff_id, p_is_reprint)
  returning id into v_job;

  return jsonb_build_object('queued', true, 'job_id', v_job, 'printer', pr.name);
end;
$function$;

-- --------------------------------------------------------------------
-- join_waitlist
-- --------------------------------------------------------------------
create or replace function public.join_waitlist(
  p_branch_id uuid,
  p_guest_name text,
  p_guest_count smallint,
  p_guest_phone text default null,
  p_quoted_wait_minutes integer default null,
  p_notes text default null
) returns jsonb
language plpgsql
security definer
set search_path to 'public', 'app', 'extensions'
as $function$
declare
  cs       record;
  v_pos    integer;
  v_id     uuid;
begin
  select * into cs from app.current_staff();
  if cs.staff_id is null or not app.staff_can('table.reserve') then
    raise exception 'you are not allowed to manage the waitlist'
      using errcode = 'insufficient_privilege';
  end if;

  -- The branch has to be the caller's own. There is no composite
  -- (restaurant_id, branch_id) key anywhere in this schema, so nothing below
  -- would object to a row stamped with this restaurant and another's branch.
  if not exists (select 1 from branches
                  where id = p_branch_id and restaurant_id = cs.restaurant_id) then
    raise exception 'that branch is not yours' using errcode = 'insufficient_privilege';
  end if;

  if coalesce(btrim(p_guest_name), '') = '' then
    raise exception 'a name is needed' using errcode = 'invalid_parameter_value';
  end if;

  -- Lock the branch's live queue so two tablets cannot take the same number.
  perform 1 from waitlist_entries
   where branch_id = p_branch_id and status in ('waiting', 'notified')
   for update;

  select coalesce(max(position), 0) + 1 into v_pos
    from waitlist_entries
   where branch_id = p_branch_id and status in ('waiting', 'notified');

  insert into waitlist_entries (restaurant_id, branch_id, guest_name, guest_phone,
                                guest_count, quoted_wait_minutes, status, position,
                                notes, created_by)
  values (cs.restaurant_id, p_branch_id, btrim(p_guest_name), nullif(btrim(p_guest_phone), ''),
          p_guest_count, p_quoted_wait_minutes, 'waiting', v_pos,
          nullif(btrim(p_notes), ''), cs.staff_id)
  returning id into v_id;

  insert into realtime_events (restaurant_id, branch_id, scope, scope_id, event_key,
                               subject_table, subject_id, payload)
  values (cs.restaurant_id, p_branch_id, 'branch', p_branch_id, 'waitlist.joined',
          'waitlist_entries', v_id,
          jsonb_build_object('guest_name', btrim(p_guest_name), 'position', v_pos));

  return jsonb_build_object('joined', true, 'entry_id', v_id, 'position', v_pos);
end;
$function$;

-- --------------------------------------------------------------------
-- seat_from_waitlist
-- --------------------------------------------------------------------
create or replace function public.seat_from_waitlist(
  p_entry_id uuid,
  p_table_id uuid
) returns jsonb
language plpgsql
security definer
set search_path to 'public', 'app', 'extensions'
as $function$
declare
  cs        record;
  e         record;
  v_busy    record;
  v_session uuid;
begin
  select * into cs from app.current_staff();
  if cs.staff_id is null or not app.staff_can('table.reserve') then
    raise exception 'you are not allowed to seat from the waitlist'
      using errcode = 'insufficient_privilege';
  end if;

  select * into e from waitlist_entries
   where id = p_entry_id and restaurant_id = cs.restaurant_id
   for update;
  if not found then
    raise exception 'no such waitlist entry' using errcode = 'no_data_found';
  end if;
  if e.status not in ('waiting', 'notified') then
    return jsonb_build_object('seated', false, 'blocked', e.status,
                              'message', format('That party is already %s.', e.status));
  end if;

  -- The entry was looked up against the caller's restaurant; the table was
  -- not looked up at all. Seating onto a foreign table marks it occupied and
  -- opens a session on it, and open_table_session matches a live session by
  -- table_id alone -- so the next real guest to scan that table's QR code is
  -- joined into this session, and their orders land on this bill.
  if not exists (select 1 from restaurant_tables
                  where id = p_table_id and restaurant_id = e.restaurant_id) then
    raise exception 'no such table' using errcode = 'no_data_found';
  end if;

  select ds.id, t.label into v_busy
  from dining_sessions ds
  join restaurant_tables t on t.id = ds.table_id
  where ds.table_id = p_table_id and ds.status in ('open', 'billing', 'settled')
  limit 1;

  if found then
    return jsonb_build_object(
      'seated', false, 'blocked', 'table_occupied',
      'message', format('Table %s is still occupied. Seat them elsewhere or wait for it to clear.',
                        v_busy.label));
  end if;

  insert into dining_sessions (restaurant_id, branch_id, table_id, session_code, status,
                               guest_count, primary_waiter_id, waiter_assignment_mode, opened_via)
  select e.restaurant_id, e.branch_id, p_table_id,
         translate(encode(gen_random_bytes(12), 'base64'), '+/=', '-_'), 'open',
         e.guest_count, t.default_waiter_id,
         case when t.default_waiter_id is not null then 'manual' else 'unassigned' end,
         'walk_in'
  from restaurant_tables t where t.id = p_table_id
  returning id into v_session;

  update restaurant_tables
     set current_session_id = v_session, state = 'occupied'
   where id = p_table_id;

  update waitlist_entries
     set status = 'seated', seated_session_id = v_session, seated_at = now(), position = null
   where id = p_entry_id;

  perform app.close_waitlist_gap(e.branch_id, e.position);

  insert into realtime_events (restaurant_id, branch_id, scope, scope_id, event_key,
                               subject_table, subject_id, payload)
  values (e.restaurant_id, e.branch_id, 'branch', e.branch_id, 'table.seated',
          'waitlist_entries', p_entry_id,
          jsonb_build_object('guest_name', e.guest_name, 'guest_count', e.guest_count));

  return jsonb_build_object('seated', true, 'session_id', v_session, 'table_id', p_table_id);
end;
$function$;

-- --------------------------------------------------------------------
-- create_reservation
-- --------------------------------------------------------------------
create or replace function create_reservation(
  p_branch_id    uuid,
  p_guest_name   text,
  p_guest_count  integer,
  p_reserved_for timestamptz,
  p_table_id     uuid default null,
  p_guest_phone  text default null,
  p_occasion     text default null,
  p_requirements text default null,
  p_hold_minutes integer default 20
)
returns jsonb
language plpgsql
security definer
set search_path = public, app
as $$
declare
  cs        record;
  v_id      uuid;
  v_ref     text;
  v_clash   record;
  v_seats   integer;
begin
  select * into cs from app.current_staff();
  if cs.staff_id is null or not app.staff_can('table.reserve') then
    raise exception 'you are not allowed to take reservations'
      using errcode = 'insufficient_privilege';
  end if;

  -- Both ids were taken on trust. The table check below only asks that the
  -- table sit in p_branch_id, never that p_branch_id be the caller's, and the
  -- clash check reads reservations by table_id with no tenant filter -- so an
  -- unchecked branch also returned another restaurant's guest_name and the
  -- time it had booked. Proving the branch is ours makes both sound: a table
  -- in our branch can only be clashed with by our own bookings.
  if not exists (select 1 from branches
                  where id = p_branch_id and restaurant_id = cs.restaurant_id) then
    raise exception 'that branch is not yours' using errcode = 'insufficient_privilege';
  end if;
  if nullif(trim(coalesce(p_guest_name, '')), '') is null then
    raise exception 'a booking needs a name to call out'
      using errcode = 'invalid_parameter_value', hint = 'no_name';
  end if;
  if p_reserved_for < now() - interval '1 hour' then
    raise exception 'that time has already passed'
      using errcode = 'invalid_parameter_value', hint = 'past';
  end if;

  if p_table_id is not null then
    select seats into v_seats from restaurant_tables
     where id = p_table_id and branch_id = p_branch_id;
    if not found then
      raise exception 'no such table at this branch' using errcode = 'no_data_found';
    end if;

    -- Two bookings on one table whose holds overlap. Checked against the hold
    -- window rather than the exact minute, because a table booked for 8pm is
    -- not free at 8:15.
    select r.reference, r.guest_name, r.reserved_for into v_clash
    from reservations r
    where r.table_id = p_table_id
      and r.status in ('pending', 'confirmed')
      and tstzrange(r.reserved_for, r.hold_until, '[)')
          && tstzrange(p_reserved_for,
                       p_reserved_for + make_interval(mins => greatest(1, p_hold_minutes)), '[)')
    limit 1;

    if found then
      return jsonb_build_object(
        'created', false, 'clash', v_clash.reference,
        'message', format('That table is already held for %s at %s.',
                          v_clash.guest_name, to_char(v_clash.reserved_for, 'HH24:MI')));
    end if;

    if v_seats is not null and p_guest_count > v_seats then
      return jsonb_build_object(
        'created', false, 'clash', null,
        'message', format('That table seats %s and the booking is for %s.', v_seats, p_guest_count));
    end if;
  end if;

  v_ref := 'RSV-' || to_char(p_reserved_for, 'YYYYMMDD') || '-'
           || lpad(app.next_document_number(cs.restaurant_id, p_branch_id, 'reservation',
                                            to_char(p_reserved_for, 'YYYYMMDD'))::text, 3, '0');

  insert into reservations (restaurant_id, branch_id, table_id, reference, guest_name,
                            guest_phone, guest_count, reserved_for, hold_minutes, hold_until,
                            occasion, special_requirements, created_by, source)
  values (cs.restaurant_id, p_branch_id, p_table_id, v_ref, trim(p_guest_name),
          nullif(trim(coalesce(p_guest_phone, '')), ''), p_guest_count, p_reserved_for,
          greatest(0, p_hold_minutes),
          p_reserved_for + make_interval(mins => greatest(0, p_hold_minutes)),
          nullif(trim(coalesce(p_occasion, '')), ''),
          nullif(trim(coalesce(p_requirements, '')), ''),
          cs.staff_id, 'manager')
  returning id into v_id;

  return jsonb_build_object('created', true, 'reservation_id', v_id, 'reference', v_ref);
end;
$$;

-- --------------------------------------------------------------------
-- seat_reservation
-- --------------------------------------------------------------------
create or replace function seat_reservation(
  p_reservation_id uuid,
  p_table_id       uuid default null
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
  cs       record;
  r        record;
  v_table  uuid;
  v_busy   record;
  v_session uuid;
begin
  select * into cs from app.current_staff();
  if cs.staff_id is null or not app.staff_can('table.reserve') then
    raise exception 'you are not allowed to seat reservations'
      using errcode = 'insufficient_privilege';
  end if;

  select * into r from reservations
   where id = p_reservation_id and restaurant_id = cs.restaurant_id
   for update;
  if not found then
    raise exception 'no such reservation' using errcode = 'no_data_found';
  end if;
  if r.status not in ('pending', 'confirmed') then
    return jsonb_build_object('seated', false, 'blocked', r.status,
                              'message', format('That booking is already %s.', r.status));
  end if;

  v_table := coalesce(p_table_id, r.table_id);
  if v_table is null then
    raise exception 'which table?' using errcode = 'invalid_parameter_value', hint = 'no_table';
  end if;

  -- p_table_id overrides the booking's own table and was never checked, so a
  -- booking of the caller's could be seated onto any table in the estate. The
  -- session opened on it would then catch the next guest who scans that QR.
  if not exists (select 1 from restaurant_tables
                  where id = v_table and restaurant_id = r.restaurant_id) then
    raise exception 'no such table' using errcode = 'no_data_found';
  end if;

  select ds.id, t.label into v_busy
  from dining_sessions ds
  join restaurant_tables t on t.id = ds.table_id
  where ds.table_id = v_table and ds.status in ('open', 'billing', 'settled')
  limit 1;

  if found then
    return jsonb_build_object(
      'seated', false, 'blocked', 'table_occupied',
      'message', format('Table %s is still occupied. Seat them elsewhere or wait for it to clear.',
                        v_busy.label));
  end if;

  -- The same shape the QR scan builds, including `opened_via`, which already
  -- has 'reservation' among its allowed values — the schema anticipated this
  -- path even though nothing had taken it yet.
  insert into dining_sessions (restaurant_id, branch_id, table_id, session_code, status,
                               guest_count, primary_waiter_id, waiter_assignment_mode, opened_via)
  select r.restaurant_id, r.branch_id, v_table,
         translate(encode(gen_random_bytes(12), 'base64'), '+/=', '-_'), 'open',
         r.guest_count, t.default_waiter_id,
         case when t.default_waiter_id is not null then 'manual' else 'unassigned' end,
         'reservation'
  from restaurant_tables t where t.id = v_table
  returning id into v_session;

  update restaurant_tables
     set current_session_id = v_session, state = 'occupied'
   where id = v_table;

  update reservations
     set status = 'seated', seated_session_id = v_session, seated_at = now(),
         table_id = v_table
   where id = p_reservation_id;

  insert into realtime_events (restaurant_id, branch_id, scope, scope_id, event_key,
                               subject_table, subject_id, payload)
  values (r.restaurant_id, r.branch_id, 'branch', r.branch_id, 'table.seated',
          'reservations', p_reservation_id,
          jsonb_build_object('guest_name', r.guest_name, 'guest_count', r.guest_count));

  return jsonb_build_object('seated', true, 'session_id', v_session, 'table_id', v_table);
end;
$$;

-- --------------------------------------------------------------------
-- record_purchase
-- --------------------------------------------------------------------
create or replace function public.record_purchase(
  p_branch_id      uuid,
  p_items          jsonb,
  p_supplier_id    uuid    default null,
  p_invoice_number text    default null,
  p_purchased_on   date    default current_date,
  p_tax_paise      bigint  default 0,
  p_notes          text    default null
) returns jsonb
language plpgsql
security definer
set search_path to 'public', 'app', 'extensions'
as $function$
declare
  cs          record;
  it          record;
  v_purchase  uuid;
  v_item      uuid;
  v_subtotal  bigint := 0;
  v_line      bigint;
  v_number    text;
  v_seq       integer;
  v_qty_stock numeric;
  v_cost_stock bigint;
  v_lines     integer := 0;
begin
  select * into cs from app.current_staff();
  if cs.staff_id is null or not app.staff_can('inventory.manage') then
    raise exception 'you are not allowed to record purchases'
      using errcode = 'insufficient_privilege';
  end if;

  -- The branch has to be the caller's own. There is no composite
  -- (restaurant_id, branch_id) key anywhere in this schema, so nothing below
  -- would object to a row stamped with this restaurant and another's branch.
  if not exists (select 1 from branches
                  where id = p_branch_id and restaurant_id = cs.restaurant_id) then
    raise exception 'that branch is not yours' using errcode = 'insufficient_privilege';
  end if;

  -- The same test the ingredient loop already makes, for the two arguments it
  -- was never applied to.
  if p_supplier_id is not null and not exists (
       select 1 from suppliers
        where id = p_supplier_id and restaurant_id = cs.restaurant_id) then
    raise exception 'no such supplier' using errcode = 'no_data_found';
  end if;

  if p_items is null or jsonb_array_length(p_items) = 0 then
    raise exception 'a purchase needs at least one line'
      using errcode = 'invalid_parameter_value';
  end if;

  -- A per-branch running number, taken under a lock so two deliveries
  -- booked at once cannot collide on the unique index.
  perform 1 from purchases where branch_id = p_branch_id for update;
  select coalesce(max(substring(purchase_number from '[0-9]+$')::integer), 0) + 1
    into v_seq
    from purchases
   where branch_id = p_branch_id
     and purchase_number ~ ('^PO-' || to_char(p_purchased_on, 'YYYYMM') || '-[0-9]+$');
  v_number := 'PO-' || to_char(p_purchased_on, 'YYYYMM') || '-' || lpad(v_seq::text, 4, '0');

  insert into purchases (restaurant_id, branch_id, supplier_id, purchase_number,
                         invoice_number, purchased_on, tax_paise, status, notes, recorded_by)
  values (cs.restaurant_id, p_branch_id, p_supplier_id, v_number,
          nullif(btrim(p_invoice_number), ''), p_purchased_on, greatest(coalesce(p_tax_paise, 0), 0),
          'received', nullif(btrim(p_notes), ''), cs.staff_id)
  returning id into v_purchase;

  for it in
    select (e->>'ingredient_id')::uuid    as ingredient_id,
           (e->>'quantity')::numeric      as quantity,
            e->>'unit_code'               as unit_code,
           (e->>'unit_cost_paise')::bigint as unit_cost_paise
      from jsonb_array_elements(p_items) e
  loop
    if it.quantity is null or it.quantity <= 0 then
      raise exception 'a purchase line needs a quantity above zero'
        using errcode = 'invalid_parameter_value';
    end if;
    if it.unit_cost_paise is null or it.unit_cost_paise < 0 then
      raise exception 'a purchase line needs a cost'
        using errcode = 'invalid_parameter_value';
    end if;

    -- The ingredient must be this restaurant's. Tenant isolation here is not
    -- left to RLS: these functions are SECURITY DEFINER and so bypass it.
    if not exists (select 1 from ingredients
                    where id = it.ingredient_id and restaurant_id = cs.restaurant_id) then
      raise exception 'no such ingredient' using errcode = 'no_data_found';
    end if;

    v_lines := v_lines + 1;

    -- total_paise is a generated column (quantity * unit_cost_paise). It is
    -- not ours to write, and reading it back rather than recomputing it is
    -- how the line total and the invoice total cannot disagree.
    insert into purchase_items (purchase_id, ingredient_id, quantity, unit_code,
                                unit_cost_paise)
    values (v_purchase, it.ingredient_id, it.quantity, it.unit_code, it.unit_cost_paise)
    returning id, total_paise into v_item, v_line;

    v_subtotal := v_subtotal + v_line;

    -- Into the ingredient's own unit, by the same factors the recipe path uses.
    select it.quantity * (um_p.to_base_factor / um_s.to_base_factor),
           (it.unit_cost_paise * (um_s.to_base_factor / um_p.to_base_factor))::bigint
      into v_qty_stock, v_cost_stock
      from ingredients i
      join units_of_measure um_s on um_s.code = i.unit_code
      join units_of_measure um_p on um_p.code = it.unit_code
     where i.id = it.ingredient_id;

    if v_qty_stock is null then
      raise exception 'cannot convert % into the stock unit', it.unit_code
        using errcode = 'invalid_parameter_value';
    end if;

    insert into stock_movements (restaurant_id, branch_id, ingredient_id, kind,
                                 quantity_delta, unit_cost_paise, purchase_item_id,
                                 reason, performed_by)
    values (cs.restaurant_id, p_branch_id, it.ingredient_id, 'purchase',
            v_qty_stock, v_cost_stock, v_item, 'goods received', cs.staff_id);

    -- A weighted average, not the latest price. What a kilo on the shelf is
    -- worth is what was paid for the stock that is actually there, which is
    -- the figure wastage below is valued at. Computed from the balance BEFORE
    -- this delivery, which the trigger has already added, so it is backed out.
    update ingredients i
       set last_purchase_paise = v_cost_stock,
           avg_cost_paise = case
             when greatest(i.stock_quantity - v_qty_stock, 0) + v_qty_stock = 0
               then v_cost_stock
             else ((greatest(i.stock_quantity - v_qty_stock, 0) * coalesce(i.avg_cost_paise, v_cost_stock)
                    + v_qty_stock * v_cost_stock)
                   / (greatest(i.stock_quantity - v_qty_stock, 0) + v_qty_stock))::bigint
           end,
           updated_at = now()
     where i.id = it.ingredient_id;
  end loop;

  update purchases
     set subtotal_paise = v_subtotal,
         total_paise    = v_subtotal + greatest(coalesce(p_tax_paise, 0), 0)
   where id = v_purchase;

  return jsonb_build_object('recorded', true, 'purchase_id', v_purchase,
                            'purchase_number', v_number, 'lines', v_lines,
                            'total_paise', v_subtotal + greatest(coalesce(p_tax_paise, 0), 0));
end;
$function$;

-- --------------------------------------------------------------------
-- record_wastage
-- --------------------------------------------------------------------
create or replace function public.record_wastage(
  p_branch_id    uuid,
  p_ingredient_id uuid,
  p_quantity     numeric,
  p_unit_code    text,
  p_kind         text,
  p_reason       text
) returns jsonb
language plpgsql
security definer
set search_path to 'public', 'app', 'extensions'
as $function$
declare
  cs          record;
  v_qty_stock numeric;
  v_avg       bigint;
  v_value     bigint;
  v_id        uuid;
begin
  select * into cs from app.current_staff();
  if cs.staff_id is null or not app.staff_can('inventory.manage') then
    raise exception 'you are not allowed to record wastage'
      using errcode = 'insufficient_privilege';
  end if;

  -- The branch has to be the caller's own. There is no composite
  -- (restaurant_id, branch_id) key anywhere in this schema, so nothing below
  -- would object to a row stamped with this restaurant and another's branch.
  if not exists (select 1 from branches
                  where id = p_branch_id and restaurant_id = cs.restaurant_id) then
    raise exception 'that branch is not yours' using errcode = 'insufficient_privilege';
  end if;

  if p_quantity is null or p_quantity <= 0 then
    raise exception 'how much was wasted?' using errcode = 'invalid_parameter_value';
  end if;
  if coalesce(btrim(p_reason), '') = '' then
    -- Wastage without a reason is just a number going down, and the point of
    -- recording it is to be able to ask why later.
    raise exception 'wastage needs a reason' using errcode = 'invalid_parameter_value';
  end if;

  select p_quantity * (um_w.to_base_factor / um_s.to_base_factor),
         coalesce(i.avg_cost_paise, i.last_purchase_paise, 0)
    into v_qty_stock, v_avg
    from ingredients i
    join units_of_measure um_s on um_s.code = i.unit_code
    join units_of_measure um_w on um_w.code = p_unit_code
   where i.id = p_ingredient_id and i.restaurant_id = cs.restaurant_id;

  if v_qty_stock is null then
    raise exception 'no such ingredient, or % cannot be converted to its unit', p_unit_code
      using errcode = 'invalid_parameter_value';
  end if;

  v_value := (v_qty_stock * v_avg)::bigint;

  insert into wastage_records (restaurant_id, branch_id, ingredient_id, kind,
                               quantity, unit_code, value_paise, reason, recorded_by)
  values (cs.restaurant_id, p_branch_id, p_ingredient_id, p_kind,
          p_quantity, p_unit_code, v_value, btrim(p_reason), cs.staff_id)
  returning id into v_id;

  insert into stock_movements (restaurant_id, branch_id, ingredient_id, kind,
                               quantity_delta, unit_cost_paise, reason, performed_by)
  values (cs.restaurant_id, p_branch_id, p_ingredient_id, 'wastage',
          -1 * v_qty_stock, v_avg, btrim(p_reason), cs.staff_id);

  return jsonb_build_object('recorded', true, 'wastage_id', v_id, 'value_paise', v_value);
end;
$function$;

-- --------------------------------------------------------------------
-- award_loyalty_points
-- --------------------------------------------------------------------
create or replace function public.award_loyalty_points(p_invoice_id uuid)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'app', 'extensions'
as $function$
declare
  cs         record;
  inv        record;
  prog       record;
  v_customer uuid;
  v_points   integer;
  v_staff    uuid;
begin
  -- This function had no caller authorisation at all: it read current_staff_id
  -- only to fill the audit column, so any signed-in user of any tenant could
  -- name any invoice and have points written into that restaurant's ledger.
  select * into cs from app.current_staff();
  if cs.staff_id is null then
    raise exception 'staff authentication required' using errcode = 'insufficient_privilege';
  end if;
  v_staff := cs.staff_id;

  -- Scoped in the lookup rather than tested after it: a bill that is not ours
  -- is simply not there, which tells the caller nothing about whether it
  -- exists elsewhere.
  select * into inv from invoices
   where id = p_invoice_id and restaurant_id = cs.restaurant_id;
  if not found then
    raise exception 'invoice not found' using errcode = 'no_data_found';
  end if;
  if inv.status <> 'paid' then
    return jsonb_build_object('awarded', false, 'reason', 'That bill is not settled.');
  end if;

  select * into prog from loyalty_programs
   where restaurant_id = inv.restaurant_id and is_active limit 1;
  if not found then
    return jsonb_build_object('awarded', false, 'reason', 'No loyalty programme is running.');
  end if;

  select customer_id into v_customer from dining_sessions where id = inv.session_id;
  if v_customer is null then
    return jsonb_build_object('awarded', false, 'reason', 'No guest on that bill.');
  end if;

  -- Once per invoice. Called twice, by a retry or two cashiers, it must not
  -- pay out twice.
  if exists (select 1 from loyalty_transactions
              where invoice_id = p_invoice_id and kind = 'earn') then
    return jsonb_build_object('awarded', false, 'reason', 'Points were already given for that bill.');
  end if;

  -- earn_rate_per_rupee_cp is in hundredths of a point per rupee, and the
  -- bill is in paise: points = paise/100 rupees x rate/100.
  v_points := ((inv.total_paise * prog.earn_rate_per_rupee_cp) / 10000)::integer;
  if v_points <= 0 then
    return jsonb_build_object('awarded', false, 'reason', 'That bill is too small to earn a point.');
  end if;

  insert into loyalty_transactions (restaurant_id, customer_id, program_id, kind, points,
                                    invoice_id, reason, performed_by, expires_on)
  values (inv.restaurant_id, v_customer, prog.id, 'earn', v_points, p_invoice_id,
          'earned on the bill', v_staff,
          case when prog.points_expiry_days is not null
               then (current_date + prog.points_expiry_days) end);

  return jsonb_build_object('awarded', true, 'points', v_points);
end;
$function$;

-- --------------------------------------------------------------------
-- suggest_upsell
-- --------------------------------------------------------------------
create or replace function suggest_upsell(
  p_session_id uuid,
  p_item_ids   uuid[],
  p_limit      smallint default null
)
returns table (
  id                      uuid,
  name                    text,
  name_translations       jsonb,
  description             text,
  description_translations jsonb,
  price_paise             bigint,
  image_url               text,
  diet                    text,
  reason_key              text
)
language plpgsql
stable
security definer
set search_path = public, app
as $$
declare
  v_restaurant uuid;
  v_branch     uuid;
  v_limit      smallint;
  v_enabled    boolean;
begin
  select ds.restaurant_id, ds.branch_id into v_restaurant, v_branch
    from dining_sessions ds
   where ds.id = p_session_id;

  if v_restaurant is null then
    return;
  end if;
  -- Two faults in one line.
  --
  -- app.staff_can checks a permission and nothing else -- it carries no tenant
  -- binding -- so on its own it let staff of any restaurant read another's menu
  -- and the co-occurrence counts behind it. app.staff_in_branch is the binding,
  -- and it is the same pair app.require_session_access uses.
  --
  -- The coalesce is the other half, and it is why this gate let ANYBODY in.
  -- app.is_customer_of_session is `p_session_id is not null and p_session_id =
  -- app.current_dining_session_id()`, which is NULL, not false, for a caller
  -- holding no session claim. `not (null or false)` is null, and a plpgsql IF
  -- on null does not fire -- so a caller who was neither the guest nor staff
  -- fell straight through the raise. This function is granted to anon.
  --
  -- 'order.view' is left exactly as it was found, and it is worth knowing that
  -- it is not a key in staff_permissions -- only 'order.view_all' is -- so
  -- app.staff_can('order.view') is false for everyone but an owner, who
  -- short-circuits to true. Among staff this arm therefore means owners. That
  -- is what it has always meant on paper; until now the null above meant it
  -- did not matter, because nobody was being turned away. Correcting the key
  -- would widen access, which is not this migration's business: only the guest
  -- app calls this function (apps/web/src/app/t/[code]/guest-app.tsx:766).
  if not coalesce(app.is_customer_of_session(p_session_id)
                  or (app.staff_can('order.view') and app.staff_in_branch(v_branch)),
                  false) then
    raise exception 'not your table';
  end if;

  select r.upsell_enabled, coalesce(p_limit, r.upsell_max)
    into v_enabled, v_limit
    from restaurants r where r.id = v_restaurant;

  if not v_enabled then
    return;
  end if;

  return query
  with cart as (
    select unnest(coalesce(p_item_ids, '{}'::uuid[])) as item_id
  ),
  cart_courses as (
    select distinct di.course
      from cart c
      join menu_items mi on mi.id = c.item_id
      left join dish_images di on di.id = mi.dish_image_id
     where di.course is not null
  ),
  together as (
    select oi2.item_id, count(distinct oi1.session_id)::int as pairs
      from order_items oi1
      join order_items oi2
        on oi2.session_id = oi1.session_id
       and oi2.item_id <> oi1.item_id
     where oi1.item_id in (select item_id from cart)
       and oi1.restaurant_id = v_restaurant
       and oi2.item_id not in (select item_id from cart)
     group by oi2.item_id
  ),
  candidate as (
    select mi.id, mi.name, mi.name_translations, mi.short_description,
           mi.description_translations, mi.base_price_paise,
           coalesce(nullif(mi.image_url, ''), di.image_url) as image_url,
           mi.diet,
           coalesce(t.pairs, 0) as pairs,
           di.course,
           mi.is_bestseller
      from menu_items mi
      left join dish_images di on di.id = mi.dish_image_id
      left join together t on t.item_id = mi.id
     where mi.restaurant_id = v_restaurant
       and (mi.branch_id is null or mi.branch_id = v_branch)
       and mi.is_available
       and mi.id not in (select item_id from cart)
  )
  select c.id, c.name, c.name_translations, c.short_description,
         c.description_translations, c.base_price_paise, c.image_url, c.diet,
         -- A key, not a sentence. The app owns the wording and the language.
         case
           when c.pairs > 0 then 'upsellPairs'
           when c.course = 'beverage' then 'upsellDrink'
           when c.course = 'bread'    then 'upsellWithCurry'
           when c.course = 'rice'     then 'upsellWithCurry'
           when c.course = 'dessert'  then 'upsellToFinish'
           when c.is_bestseller       then 'upsellPopular'
           else 'upsellMightLike'
         end as reason_key
    from candidate c
   order by
     c.pairs desc,
     case
       when c.course is null then 4
       when c.course in (select course from cart_courses) then 3
       when c.course = 'beverage' then 0
       when c.course in ('bread','rice') then 1
       when c.course = 'dessert' then 2
       else 3
     end,
     c.is_bestseller desc,
     c.base_price_paise desc
   limit greatest(v_limit, 1);
end;
$$;

-- --------------------------------------------------------------------
-- record_expense
-- --------------------------------------------------------------------
create or replace function record_expense(
  p_category_key   text,
  p_amount_paise   bigint,
  p_description    text,
  p_expense_date   date default current_date,
  p_tax_paise      bigint default 0,
  p_payment_method text default null,
  p_reference      text default null,
  p_supplier_id    uuid default null,
  p_is_recurring   boolean default false,
  p_recurrence     text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, app
as $$
declare
  cs       record;
  v_cat    uuid;
  v_id     uuid;
begin
  select * into cs from app.current_staff();
  if cs.staff_id is null or not app.staff_can('expense.manage') then
    raise exception 'you are not allowed to record expenses'
      using errcode = 'insufficient_privilege';
  end if;

  -- The category is resolved against the caller's restaurant below; the
  -- supplier never was, so an expense could be booked against a stranger.
  if p_supplier_id is not null and not exists (
       select 1 from suppliers
        where id = p_supplier_id and restaurant_id = cs.restaurant_id) then
    raise exception 'no such supplier' using errcode = 'no_data_found';
  end if;
  if cs.branch_id is null then
    raise exception 'an expense belongs to a branch, and your account is not tied to one'
      using errcode = 'invalid_parameter_value', hint = 'no_branch';
  end if;
  if p_amount_paise is null or p_amount_paise <= 0 then
    raise exception 'an expense is for a positive amount'
      using errcode = 'invalid_parameter_value', hint = 'bad_amount';
  end if;
  if nullif(trim(coalesce(p_description, '')), '') is null then
    raise exception 'say what it was for — an amount with no description is useless at year end'
      using errcode = 'invalid_parameter_value', hint = 'no_description';
  end if;
  if p_tax_paise < 0 or p_tax_paise > p_amount_paise then
    raise exception 'the tax cannot be more than the expense itself'
      using errcode = 'invalid_parameter_value', hint = 'bad_tax';
  end if;
  if p_is_recurring and p_recurrence is null then
    raise exception 'how often does it recur?'
      using errcode = 'invalid_parameter_value', hint = 'no_recurrence';
  end if;

  -- The restaurant's own category wins over the shared one of the same key,
  -- which is what lets a restaurant rename "Miscellaneous" without the
  -- platform's catalogue changing underneath everyone else.
  select id into v_cat from expense_categories
   where key = p_category_key and is_active
     and restaurant_id is not distinct from cs.restaurant_id;
  if v_cat is null then
    select id into v_cat from expense_categories
     where key = p_category_key and is_active and restaurant_id is null;
  end if;
  if v_cat is null then
    raise exception 'no expense category called %', p_category_key
      using errcode = 'no_data_found', hint = 'bad_category';
  end if;

  insert into expenses (restaurant_id, branch_id, category_id, supplier_id, expense_date,
                        amount_paise, tax_paise, description, reference, payment_method,
                        is_recurring, recurrence, recorded_by)
  values (cs.restaurant_id, cs.branch_id, v_cat, p_supplier_id, p_expense_date,
          p_amount_paise, coalesce(p_tax_paise, 0), trim(p_description),
          nullif(trim(coalesce(p_reference, '')), ''), p_payment_method,
          p_is_recurring, p_recurrence, cs.staff_id)
  returning id into v_id;

  return jsonb_build_object('expense_id', v_id, 'amount_paise', p_amount_paise);
end;
$$;

-- --------------------------------------------------------------------
-- split_invoice
-- --------------------------------------------------------------------
create or replace function public.split_invoice(
  p_invoice_id uuid,
  p_strategy   text,
  p_ways       integer default null,
  p_parts      jsonb   default null
) returns jsonb
language plpgsql
security definer
set search_path to 'public', 'app', 'extensions'
as $function$
declare
  cs            record;
  inv           record;
  v_count       integer;
  v_base        bigint;
  v_remainder   bigint;
  v_assigned    bigint := 0;
  v_lines_total bigint;
  v_adjust      bigint;
  v_amount      bigint;
  v_part        jsonb;
  v_idx         integer := 0;
  v_split_id    uuid;
  v_line        jsonb;
  v_bad         text;
  v_result      jsonb;
begin
  select * into cs from app.current_staff();
  if cs.staff_id is null or not app.staff_can('bill.split') then
    raise exception 'you are not allowed to split a bill'
      using errcode = 'insufficient_privilege';
  end if;

  select * into inv from invoices
   where id = p_invoice_id and restaurant_id = cs.restaurant_id;
  if not found then
    raise exception 'no such invoice' using errcode = 'no_data_found';
  end if;
  if inv.voided_at is not null then
    raise exception 'a voided bill cannot be split' using errcode = 'invalid_parameter_value';
  end if;
  if inv.status = 'draft' then
    raise exception 'issue the bill before splitting it'
      using errcode = 'invalid_parameter_value',
            hint = 'a draft still changes; splits of it would not add up for long';
  end if;
  -- Money already taken against the bill as a whole has no split to belong
  -- to, so the set could never balance. Paid splits are a different matter
  -- and are refused further down, by name.
  if inv.paid_paise > 0 and not exists (
       select 1 from invoice_splits where invoice_id = p_invoice_id and status <> 'cancelled') then
    raise exception 'this bill has already been part paid; reopen it before splitting'
      using errcode = 'invalid_parameter_value';
  end if;
  if exists (select 1 from invoice_splits
              where invoice_id = p_invoice_id and status <> 'cancelled' and paid_paise > 0) then
    raise exception 'one of these splits has already been paid; cancel it first'
      using errcode = 'invalid_parameter_value';
  end if;

  -- Re-splitting replaces the previous arrangement. Deleting rather than
  -- cancelling, because nothing has been paid against them and a cancelled
  -- row that nobody ever owed is noise in the bill's history.
  delete from invoice_splits where invoice_id = p_invoice_id;

  if p_strategy = 'equal' then
    v_count := p_ways;
    if coalesce(v_count, 0) < 2 then
      raise exception 'an equal split needs at least two ways'
        using errcode = 'invalid_parameter_value';
    end if;
    v_base := inv.total_paise / v_count;
    v_remainder := inv.total_paise - (v_base * v_count);
    if v_base = 0 then
      raise exception 'this bill is too small to split % ways', v_count
        using errcode = 'invalid_parameter_value';
    end if;

    for v_idx in 1 .. v_count loop
      insert into invoice_splits (restaurant_id, branch_id, invoice_id, split_number,
                                  label, strategy, amount_paise, payment_reference, created_by)
      values (inv.restaurant_id, inv.branch_id, p_invoice_id, v_idx,
              coalesce(p_parts -> (v_idx - 1) ->> 'label', 'Guest ' || v_idx),
              'equal',
              -- The earliest splits carry the leftover paise.
              v_base + case when v_idx <= v_remainder then 1 else 0 end,
              inv.invoice_number || '-' || v_idx, cs.staff_id);
    end loop;

  elsif p_strategy = 'custom' then
    if jsonb_typeof(p_parts) <> 'array' or jsonb_array_length(p_parts) < 2 then
      raise exception 'a custom split needs at least two amounts'
        using errcode = 'invalid_parameter_value';
    end if;
    for v_part in select * from jsonb_array_elements(p_parts) loop
      v_idx := v_idx + 1;
      v_amount := (v_part ->> 'amount_paise')::bigint;
      if coalesce(v_amount, 0) <= 0 then
        raise exception 'every share must be more than nothing'
          using errcode = 'invalid_parameter_value';
      end if;
      v_assigned := v_assigned + v_amount;
      insert into invoice_splits (restaurant_id, branch_id, invoice_id, split_number,
                                  label, strategy, amount_paise, payment_reference, created_by)
      values (inv.restaurant_id, inv.branch_id, p_invoice_id, v_idx,
              coalesce(v_part ->> 'label', 'Guest ' || v_idx), 'custom', v_amount,
              inv.invoice_number || '-' || v_idx, cs.staff_id);
    end loop;
    -- Said plainly here, in rupees, rather than left to the trigger's
    -- message about paise: this one is a person mistyping, not a bug.
    if v_assigned <> inv.total_paise then
      raise exception 'the shares add up to %, but the bill is %',
        round(v_assigned / 100.0, 2), round(inv.total_paise / 100.0, 2)
        using errcode = 'invalid_parameter_value', hint = 'invoice_splits_must_balance';
    end if;

  elsif p_strategy = 'by_items' then
    if jsonb_typeof(p_parts) <> 'array' or jsonb_array_length(p_parts) < 2 then
      raise exception 'splitting by items needs at least two people'
        using errcode = 'invalid_parameter_value';
    end if;

    -- A line id that is not on this bill. The coverage check below starts
    -- from this invoice's own lines, so a stranger is never looked at: it
    -- contributes nothing to any share and is then stored in
    -- invoice_split_lines pointing somewhere else entirely.
    select string_agg(distinct ln ->> 'line_id', ', ') into v_bad
      from jsonb_array_elements(p_parts) part,
           jsonb_array_elements(part -> 'lines') ln
     where not exists (select 1 from invoice_lines l
                        where l.id = (ln ->> 'line_id')::uuid
                          and l.invoice_id = p_invoice_id);
    if v_bad is not null then
      raise exception 'these lines are not on this bill: %', v_bad
        using errcode = 'invalid_parameter_value';
    end if;

    -- Every line must be accounted for, in whole. A line left out, or
    -- shared 50/30, is money nobody is being asked to pay.
    select string_agg(l.description, ', ') into v_bad
      from invoice_lines l
      left join (
        select (ln ->> 'line_id')::uuid as line_id,
               sum(coalesce((ln ->> 'share_bp')::integer, 10000)) as bp
          from jsonb_array_elements(p_parts) part,
               jsonb_array_elements(part -> 'lines') ln
         group by 1
      ) a on a.line_id = l.id
     where l.invoice_id = p_invoice_id
       and coalesce(a.bp, 0) <> 10000;
    if v_bad is not null then
      raise exception 'these are not fully shared out: %', v_bad
        using errcode = 'invalid_parameter_value';
    end if;

    -- What each person's dishes come to, before the bill-level figures.
    create temp table if not exists _split_scratch (
      idx integer, label text, lines jsonb, lines_total bigint) on commit drop;
    delete from _split_scratch;

    for v_part in select * from jsonb_array_elements(p_parts) loop
      v_idx := v_idx + 1;
      select coalesce(sum(l.total_paise * coalesce((ln ->> 'share_bp')::integer, 10000) / 10000), 0)
        into v_lines_total
        from jsonb_array_elements(v_part -> 'lines') ln
        join invoice_lines l on l.id = (ln ->> 'line_id')::uuid
       where l.invoice_id = p_invoice_id;
      insert into _split_scratch values (v_idx, coalesce(v_part ->> 'label', 'Guest ' || v_idx),
                                         v_part -> 'lines', v_lines_total);
    end loop;

    select coalesce(sum(lines_total), 0) into v_lines_total from _split_scratch;
    if v_lines_total = 0 then
      raise exception 'none of these people were given anything'
        using errcode = 'invalid_parameter_value';
    end if;
    -- The bill-level discount, the service charge and the rounding: nobody's
    -- dish, everybody's share.
    v_adjust := inv.total_paise - v_lines_total;

    v_count := (select count(*) from _split_scratch);
    for v_part in select to_jsonb(s) from _split_scratch s order by s.idx loop
      v_idx := (v_part ->> 'idx')::integer;
      if v_idx = v_count then
        -- The last one takes what is left, so the set is exact rather than
        -- a few paise short of the bill.
        v_amount := inv.total_paise - v_assigned;
      else
        v_amount := (v_part ->> 'lines_total')::bigint
                  + (v_adjust * (v_part ->> 'lines_total')::bigint) / v_lines_total;
      end if;
      v_assigned := v_assigned + v_amount;

      insert into invoice_splits (restaurant_id, branch_id, invoice_id, split_number,
                                  label, strategy, amount_paise, payment_reference, created_by)
      values (inv.restaurant_id, inv.branch_id, p_invoice_id, v_idx,
              v_part ->> 'label', 'by_items', v_amount,
              inv.invoice_number || '-' || v_idx, cs.staff_id)
      returning id into v_split_id;

      for v_line in select * from jsonb_array_elements(v_part -> 'lines') loop
        insert into invoice_split_lines (split_id, invoice_line_id, share_bp)
        values (v_split_id, (v_line ->> 'line_id')::uuid,
                coalesce((v_line ->> 'share_bp')::integer, 10000));
      end loop;
    end loop;

  else
    raise exception 'unknown way to split a bill: %', p_strategy
      using errcode = 'invalid_parameter_value';
  end if;

  select jsonb_build_object(
           'invoice_id', p_invoice_id,
           'strategy', p_strategy,
           'splits', jsonb_agg(jsonb_build_object(
             'id', s.id, 'split_number', s.split_number, 'label', s.label,
             'amount_paise', s.amount_paise, 'payment_reference', s.payment_reference)
             order by s.split_number))
    into v_result
    from invoice_splits s where s.invoice_id = p_invoice_id and s.status <> 'cancelled';

  -- No explicit audit call here. 0019 audits by trigger, on the tables it
  -- names, and inventing a write_audit() that does not exist to log a table
  -- that is not on that list would be two mistakes rather than one. If
  -- splits should be audited, that belongs in 0019's list, not in this
  -- function's body.
  return v_result;
end;
$function$;

-- --------------------------------------------------------------------
-- clear_invoice_splits
-- --------------------------------------------------------------------
create or replace function public.clear_invoice_splits(p_invoice_id uuid)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'app', 'extensions'
as $function$
declare cs record; v_n integer;
begin
  select * into cs from app.current_staff();
  if cs.staff_id is null or not app.staff_can('bill.split') then
    raise exception 'you are not allowed to split a bill'
      using errcode = 'insufficient_privilege';
  end if;
  -- The delete below is tenant-scoped, but this pre-check was not, so naming
  -- a stranger's invoice answered whether one of its splits had been paid.
  if exists (select 1 from invoice_splits s
              join invoices i on i.id = s.invoice_id
                             and i.restaurant_id = cs.restaurant_id
              where s.invoice_id = p_invoice_id
                and s.status <> 'cancelled' and s.paid_paise > 0) then
    raise exception 'one of these splits has already been paid'
      using errcode = 'invalid_parameter_value';
  end if;
  delete from invoice_splits s
   where s.invoice_id = p_invoice_id
     and exists (select 1 from invoices i
                  where i.id = s.invoice_id and i.restaurant_id = cs.restaurant_id);
  get diagnostics v_n = row_count;
  return jsonb_build_object('cleared', v_n);
end;
$function$;
