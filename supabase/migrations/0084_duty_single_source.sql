-- 0084 — the open duty row is the authority, not staff.is_on_duty (module 11).
--
-- THE BUG, AS IT REACHED A CASHIER
--
--   duplicate key value violates unique constraint "duty_sessions_one_open_idx"
--
-- raised by pressing "on duty" in the cashier panel. Nothing about the press
-- was wrong; the account had been in an impossible state for a day.
--
-- Duty is written down twice. staff_duty_sessions holds a row per shift, open
-- while ended_at is null, and 0004 put a unique index across it so one person
-- cannot be on duty twice:
--
--   create unique index duty_sessions_one_open_idx
--     on staff_duty_sessions (staff_id) where ended_at is null;
--
-- staff.is_on_duty, duty_started_at and current_duty_session_id are a copy of
-- the same fact, kept so that a screen listing who is on the floor does not
-- join a history table on every paint. 0024's set_duty_status read the copy
-- and wrote the record:
--
--   if me.is_on_duty then return already; end if;
--   insert into staff_duty_sessions ...
--
-- So when the copy drifted, the guard answered for the copy and the insert
-- was judged by the record. A row was open, is_on_duty said false, the guard
-- waved the press through, and the index — correctly — refused. The one
-- defence that knew the truth was the one that could only say no.
--
-- The person could not go on duty, and could not go off duty either: the
-- other branch returns early on the same false flag. Nothing in any screen
-- could clear it. Found on the live database: one of the six seeded accounts,
-- the cashier, open row since yesterday with is_on_duty false.
--
-- HOW THE COPY DRIFTS
--
-- 0024's off-duty path closed the row by the pointer:
--
--   update staff_duty_sessions set ended_at = now() ...
--    where id = me.current_duty_session_id;
--   update staff set is_on_duty = false, current_duty_session_id = null ...
--
-- If the pointer was null or stale the first statement matched nothing and
-- the second still ran. Going off duty then left the row open forever, and
-- staff_current_duty_fkey is ON DELETE SET NULL, so deleting a duty session
-- nulls the pointer and arms exactly that. The seed reached the same state by
-- writing the two tables independently.
--
-- THE FIX
--
-- Read the record, not the copy. The open row decides whether someone is on
-- duty; is_on_duty is only ever written to agree with it. That makes both
-- directions idempotent and self-healing:
--
--   on duty, row already open  -> adopt it, re-point the copy, say "already"
--   on duty, no open row       -> insert, as before
--   off duty, row open         -> close it by staff_id, never by the pointer
--   off duty, no open row      -> clear the copy, say "already"
--
-- The insert now runs only when a locked read in the same transaction found
-- no open row, so duty_sessions_one_open_idx cannot be reached by this path
-- at all. It stays, as the backstop it was meant to be.
--
-- Note what is NOT changed: the index, the table, and the handover rules. The
-- shape of the data was right. Only the function was asking the wrong table.

-- ---------------------------------------------------------------------
-- Repair the accounts already stranded
-- ---------------------------------------------------------------------
--
-- An open row whose staff flag says off duty is a shift nobody can account
-- for: the person left at a time that was never written down. 0077 already
-- decided what to do when the clock did not witness the end — cap it, and
-- mark it 'auto_timeout' so the minutes are visibly not a measurement — and
-- this uses that same rule rather than inventing a second one. Capping at
-- sixteen hours is what sweep_stale_duty would do on its next run anyway.
--
-- Adopting such a row instead would be worse: the cashier would come on duty
-- today and be credited with yesterday morning onwards.
do $$
declare v_n integer;
begin
  with stranded as (
    select d.id, d.started_at
      from staff_duty_sessions d
      join staff s on s.id = d.staff_id
     where d.ended_at is null
       and not s.is_on_duty
  ), capped as (
    update staff_duty_sessions d
       set ended_at = least(now(), s.started_at + interval '16 hours'),
           end_reason = 'auto_timeout'
      from stranded s
     where d.id = s.id
    returning d.id
  )
  select count(*) into v_n from capped;

  -- Whatever the flag said, the pointer must not outlive the row it names.
  update staff s
     set current_duty_session_id = null, duty_started_at = null
   where not s.is_on_duty
     and s.current_duty_session_id is not null;

  raise notice 'closed % stranded duty session(s)', v_n;
end $$;

-- The mirror case: the flag says on duty but no row is open. Rare, and the
-- new function heals it on the next press, but a report run before that press
-- would still read a shift that no row supports.
update staff s
   set is_on_duty = false, duty_started_at = null, current_duty_session_id = null
 where s.is_on_duty
   and not exists (
     select 1 from staff_duty_sessions d
      where d.staff_id = s.id and d.ended_at is null
   );

-- ---------------------------------------------------------------------
-- set_duty_status, reading the record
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
  v_open        uuid;
  v_open_since  timestamptz;
begin
  if v_staff is null then
    raise exception 'staff authentication required' using errcode = 'insufficient_privilege';
  end if;

  select * into me from staff where id = v_staff for update;

  -- The authority. Locked in the same transaction as the staff row, so two
  -- presses from two devices cannot both find it empty and both insert.
  select id, started_at into v_open, v_open_since
    from staff_duty_sessions
   where staff_id = v_staff and ended_at is null
   for update;

  if p_on_duty then
    if v_open is not null then
      -- On duty already by the only measure that counts. Re-point the copy,
      -- which is how an account that had drifted comes back into agreement.
      update staff
         set is_on_duty = true,
             duty_started_at = v_open_since,
             current_duty_session_id = v_open
       where id = v_staff;

      return jsonb_build_object('is_on_duty', true, 'already', true,
                                'duty_session_id', v_open);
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

  if v_open is null then
    -- Nothing open, so nothing to close. Clear the copy in case it disagreed,
    -- rather than returning and leaving the account unable to come on duty.
    update staff
       set is_on_duty = false, duty_started_at = null, current_duty_session_id = null
     where id = v_staff
       and (is_on_duty or current_duty_session_id is not null or duty_started_at is not null);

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

  -- Closed by staff_id, not by staff.current_duty_session_id. That pointer is
  -- the copy, it is nullable, and ON DELETE SET NULL can empty it behind us —
  -- closing by it is how rows were left open in the first place.
  update staff_duty_sessions
     set ended_at = now(), ended_by = v_staff,
         end_reason = case when p_handover_to_staff_id is not null then 'handover' else 'self' end,
         handover_to_staff_id = p_handover_to_staff_id,
         handover_notes = nullif(p_note, '')
   where id = v_open;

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
