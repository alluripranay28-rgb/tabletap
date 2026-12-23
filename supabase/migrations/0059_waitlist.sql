-- 0059 — the waitlist.
--
-- waitlist_entries has existed since the table-management migration with
-- policies, a status check and a `position` column, and nothing has ever
-- written to it. This is the door: people waiting for a table that is not
-- free yet, which is a different thing from a reservation and is why it is
-- a different table.
--
-- These are RPCs rather than direct writes because `position` has to be
-- assigned and re-assigned under concurrency. Two hosts adding a party at
-- the same moment on two tablets must not both become number 4, and when
-- number 2 gives up, 3, 4 and 5 have to close the gap. A client doing
-- read-then-write cannot promise either.

-- A party seated off the waitlist is a walk-in, and that is the whole point
-- of the distinction: they arrived without booking, waited, and were given a
-- table. opened_via enumerated qr_scan, waiter, manager and reservation —
-- reservation having been added when seat_reservation was written. Recording
-- these as 'manager' would be true of who pressed the button and false about
-- how the table came to be occupied, and the daily report that asks how many
-- covers came from bookings versus the door would quietly answer wrong.
--
-- Widening a check constraint cannot invalidate an existing row, so this is
-- safe to apply to a running restaurant.
alter table dining_sessions drop constraint if exists dining_sessions_opened_via_check;
alter table dining_sessions add constraint dining_sessions_opened_via_check
  check (opened_via in ('qr_scan', 'waiter', 'manager', 'reservation', 'walk_in'));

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

-- Marking someone notified, or recording that they gave up and left. Seating
-- is separate, below, because it has to open a session.
create or replace function public.update_waitlist_entry(
  p_entry_id uuid,
  p_status text
) returns jsonb
language plpgsql
security definer
set search_path to 'public', 'app', 'extensions'
as $function$
declare
  cs record;
  e  record;
begin
  select * into cs from app.current_staff();
  if cs.staff_id is null or not app.staff_can('table.reserve') then
    raise exception 'you are not allowed to manage the waitlist'
      using errcode = 'insufficient_privilege';
  end if;

  if p_status not in ('notified', 'left', 'expired') then
    raise exception 'use seat_from_waitlist to seat somebody'
      using errcode = 'invalid_parameter_value';
  end if;

  select * into e from waitlist_entries
   where id = p_entry_id and restaurant_id = cs.restaurant_id
   for update;
  if not found then
    raise exception 'no such waitlist entry' using errcode = 'no_data_found';
  end if;
  if e.status not in ('waiting', 'notified') then
    return jsonb_build_object('updated', false, 'blocked', e.status,
                              'message', format('That party is already %s.', e.status));
  end if;

  update waitlist_entries
     set status      = p_status,
         notified_at = case when p_status = 'notified' then now() else notified_at end,
         left_at     = case when p_status in ('left', 'expired') then now() else left_at end,
         -- Someone who has gone is out of the queue, so they hold no number.
         position    = case when p_status in ('left', 'expired') then null else position end
   where id = p_entry_id;

  if p_status in ('left', 'expired') then
    perform app.close_waitlist_gap(e.branch_id, e.position);
  end if;

  return jsonb_build_object('updated', true, 'status', p_status);
end;
$function$;

-- Closing the gap is its own function because two different paths create one:
-- a party that leaves, and a party that is seated.
create or replace function app.close_waitlist_gap(p_branch_id uuid, p_vacated integer)
returns void
language sql
security definer
set search_path to 'public', 'app'
as $function$
  update waitlist_entries
     set position = position - 1
   where branch_id = p_branch_id
     and status in ('waiting', 'notified')
     and position > p_vacated;
$function$;

-- Seating from the waitlist. Deliberately the same shape as
-- seat_reservation: the same occupancy check, the same session insert, the
-- same table update, so a party seated from the door is indistinguishable
-- downstream from one with a booking.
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

revoke all on function public.join_waitlist(uuid, text, smallint, text, integer, text) from public;
revoke all on function public.update_waitlist_entry(uuid, text) from public;
revoke all on function public.seat_from_waitlist(uuid, uuid) from public;
revoke all on function app.close_waitlist_gap(uuid, integer) from public;
grant execute on function public.join_waitlist(uuid, text, smallint, text, integer, text) to authenticated;
grant execute on function public.update_waitlist_entry(uuid, text) to authenticated;
grant execute on function public.seat_from_waitlist(uuid, uuid) to authenticated;
