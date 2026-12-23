-- =====================================================================
-- 0034 — Reservations (requirement 17)
--
-- The booking itself is an ordinary insert the policy already allows. What
-- needs a function is seating one, because that is where a reservation meets
-- a real table and the two can disagree: the table may have been taken by a
-- walk-in while the booking sat in the diary.
-- =====================================================================

-- ---------------------------------------------------------------------
-- create_reservation — a booking, with the double-booking check the diary
-- cannot do for itself.
-- ---------------------------------------------------------------------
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

-- ---------------------------------------------------------------------
-- seat_reservation — the booking becomes a dining session.
--
-- The table may have been taken since. Rather than refusing, this says what
-- is in the way, because the host standing at the door needs to know whether
-- to wait or to seat them elsewhere.
-- ---------------------------------------------------------------------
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

-- ---------------------------------------------------------------------
-- A booking that never turned up. Separate from cancelling, because the two
-- mean different things to a regular's history: one is a courtesy, the other
-- is a fact worth remembering when they book again.
-- ---------------------------------------------------------------------
create or replace function close_reservation(
  p_reservation_id uuid,
  p_outcome        text,          -- 'cancelled' | 'no_show' | 'completed'
  p_reason         text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, app
as $$
declare
  cs record;
  r  record;
begin
  select * into cs from app.current_staff();
  if cs.staff_id is null or not app.staff_can('table.reserve') then
    raise exception 'you are not allowed to change reservations'
      using errcode = 'insufficient_privilege';
  end if;
  if p_outcome not in ('cancelled', 'no_show', 'completed') then
    raise exception 'outcome must be cancelled, no_show or completed'
      using errcode = 'invalid_parameter_value';
  end if;

  select * into r from reservations
   where id = p_reservation_id and restaurant_id = cs.restaurant_id for update;
  if not found then
    raise exception 'no such reservation' using errcode = 'no_data_found';
  end if;

  update reservations
     set status = p_outcome,
         cancelled_by = case when p_outcome = 'cancelled' then cs.staff_id else cancelled_by end,
         cancelled_at = case when p_outcome = 'cancelled' then now() else cancelled_at end,
         cancellation_reason = case when p_outcome = 'cancelled'
                                    then nullif(trim(coalesce(p_reason, '')), '')
                                    else cancellation_reason end,
         no_show_marked_at = case when p_outcome = 'no_show' then now() else no_show_marked_at end
   where id = p_reservation_id;

  return jsonb_build_object('reservation_id', p_reservation_id, 'status', p_outcome);
end;
$$;

revoke all on function create_reservation(uuid, text, integer, timestamptz, uuid, text, text, text, integer) from public;
revoke all on function seat_reservation(uuid, uuid) from public;
revoke all on function close_reservation(uuid, text, text) from public;
grant execute on function create_reservation(uuid, text, integer, timestamptz, uuid, text, text, text, integer) to authenticated;
grant execute on function seat_reservation(uuid, uuid) to authenticated;
grant execute on function close_reservation(uuid, text, text) to authenticated;
