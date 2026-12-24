-- 0077 — attendance and performance over a period (module 48).
--
-- Everything this module needs has been written down since 0004. Module 11's
-- set_duty_status has been inserting a staff_duty_sessions row on every
-- on-duty toggle since 0024, with duration_minutes generated so that "hours
-- worked" can never disagree with the clock. 0021 built v_staff_performance
-- over it.
--
-- WHAT WAS ACTUALLY MISSING: a period.
--
-- v_staff_performance has no date window at all. Asked how many hours Suresh
-- worked, it answers "since the day he was hired" — true, and useless for
-- paying him on Friday or reviewing him on Monday. Every number here is the
-- same number v_staff_performance reports, bounded by two dates.
--
-- AND THE SHAPE OF THE REAL PROBLEM: people forget to clock out.
--
-- 0004's end_reason CHECK has allowed 'auto_timeout' and 'shift_closed'
-- since the first migration and nothing has ever set either. A waiter who
-- went home on Tuesday without toggling off is still on duty today, and his
-- Tuesday shows forty hours. Three things close that gap, in order of how
-- much they trust a human:
--
--   close_day       — the business day ended; nobody is still on duty.
--   sweep_stale_duty — a session past a plausible shift length is a
--                      forgotten toggle, not a heroic double. Capped, and
--                      marked as capped, so the number is visibly not a
--                      measurement.
--   correct_duty_session — a supervisor who knows what actually happened
--                      fixes the times by hand. Audited.
--
-- A capped session is never silently treated as fact: auto_timeout minutes
-- are reported separately from worked minutes, so a manager reading the week
-- can see which of it the clock actually witnessed.

-- Attendance for a branch over a window, one row per person.
create or replace function public.staff_attendance(
  p_branch_id uuid,
  p_from      date default null,
  p_to        date default null
) returns table (
  staff_id             uuid,
  full_name            text,
  role                 app.staff_role,
  is_on_duty           boolean,
  days_present         integer,
  sessions_count       integer,
  minutes_worked       integer,
  minutes_auto_capped  integer,
  first_in             timestamptz,
  last_out             timestamptz,
  still_open           integer,
  items_served         integer,
  tables_served        integer,
  requests_handled     integer,
  avg_response_seconds numeric,
  cash_collected_paise bigint,
  payments_verified    integer
)
language plpgsql
stable
security definer
set search_path to 'public', 'app', 'extensions'
as $function$
declare cs record; b record; v_from date; v_to date; v_start timestamptz; v_end timestamptz;
begin
  select * into cs from app.current_staff();
  if cs.staff_id is null or not app.staff_can('staff.view_performance') then
    raise exception 'you are not allowed to see staff performance'
      using errcode = 'insufficient_privilege';
  end if;
  select * into b from branches where id = p_branch_id and restaurant_id = cs.restaurant_id;
  if not found then
    raise exception 'no such branch' using errcode = 'no_data_found';
  end if;

  -- The restaurant's own week, not the server's. Default: the last seven
  -- days including today, which is what someone asking on a Friday means.
  v_to   := coalesce(p_to, (now() at time zone b.timezone)::date);
  v_from := coalesce(p_from, v_to - 6);
  if v_from > v_to then
    raise exception 'the period starts after it ends' using errcode = 'invalid_parameter_value';
  end if;
  -- Half-open, so a session beginning at midnight on the last day counts
  -- once and only once.
  v_start := (v_from::timestamp) at time zone b.timezone;
  v_end   := ((v_to + 1)::timestamp) at time zone b.timezone;

  return query
  select
    s.id, s.full_name, s.role, s.is_on_duty,
    coalesce(d.days_present, 0)::integer,
    coalesce(d.sessions_count, 0)::integer,
    coalesce(d.minutes_worked, 0)::integer,
    coalesce(d.minutes_capped, 0)::integer,
    d.first_in, d.last_out,
    coalesce(d.still_open, 0)::integer,
    coalesce(srv.items_served, 0)::integer,
    coalesce(srv.tables_served, 0)::integer,
    coalesce(req.requests_handled, 0)::integer,
    req.avg_response_seconds,
    coalesce(csh.cash_paise, 0)::bigint,
    coalesce(ver.verified, 0)::integer
  from staff s
  left join lateral (
    select
      count(distinct (ds.started_at at time zone b.timezone)::date) as days_present,
      count(*)                                                      as sessions_count,
      -- A session still running is counted up to now, so today's figure
      -- means something before anybody clocks out.
      sum(greatest(0, (extract(epoch from (
            least(coalesce(ds.ended_at, now()), v_end)
            - greatest(ds.started_at, v_start))) / 60)::integer))    as minutes_worked,
      sum(case when ds.end_reason = 'auto_timeout'
               then coalesce(ds.duration_minutes, 0) else 0 end)     as minutes_capped,
      min(ds.started_at)                                             as first_in,
      max(ds.ended_at)                                               as last_out,
      count(*) filter (where ds.ended_at is null)                    as still_open
      from staff_duty_sessions ds
     where ds.staff_id = s.id
       and ds.started_at < v_end
       and coalesce(ds.ended_at, now()) >= v_start
  ) d on true
  left join lateral (
    select count(*) as items_served, count(distinct oi.session_id) as tables_served
      from order_items oi
     where oi.served_by = s.id and oi.status = 'served'
       and oi.served_at >= v_start and oi.served_at < v_end
  ) srv on true
  left join lateral (
    select count(*) filter (where sr.completed_by = s.id) as requests_handled,
           avg(sr.response_seconds) filter (where sr.acknowledged_by = s.id)
             as avg_response_seconds
      from service_requests sr
     where (sr.completed_by = s.id or sr.acknowledged_by = s.id)
       and sr.created_at >= v_start and sr.created_at < v_end
  ) req on true
  left join lateral (
    select sum(cc.amount_received_paise) as cash_paise
      from cash_collections cc
     where cc.collected_by = s.id and cc.status = 'collected'
       and cc.collected_at >= v_start and cc.collected_at < v_end
  ) csh on true
  left join lateral (
    select count(*) as verified
      from payments p
     where p.verified_by = s.id and p.status = 'verified'
       and p.verified_at >= v_start and p.verified_at < v_end
  ) ver on true
  where s.restaurant_id = cs.restaurant_id
    and (s.branch_id = p_branch_id or s.branch_id is null)
    and s.is_active
  order by s.full_name;
end;
$function$;

-- One person, day by day. What a payroll query and a "were you here on
-- Tuesday?" conversation both need.
--
-- Dropped first because create-or-replace cannot change a set-returning
-- function's return type, and this one gained open_session_id after its
-- first shape proved unusable: it asked a supervisor to type a uuid.
drop function if exists public.staff_attendance_days(uuid, date, date);
create or replace function public.staff_attendance_days(
  p_staff_id uuid,
  p_from     date default null,
  p_to       date default null
) returns table (
  business_date date,
  sessions      integer,
  minutes       integer,
  first_in      timestamptz,
  last_out      timestamptz,
  capped        boolean,
  corrected     boolean,
  -- So a supervisor can fix a missed clock-out by pressing the day it
  -- happened on. Asking them to find and type a uuid is not a flow anybody
  -- would use.
  open_session_id uuid
)
language plpgsql
stable
security definer
set search_path to 'public', 'app', 'extensions'
as $function$
declare cs record; st record; v_tz text; v_from date; v_to date;
begin
  select * into cs from app.current_staff();
  if cs.staff_id is null then
    raise exception 'staff authentication required' using errcode = 'insufficient_privilege';
  end if;
  select * into st from staff where id = p_staff_id and restaurant_id = cs.restaurant_id;
  if not found then
    raise exception 'no such staff member' using errcode = 'no_data_found';
  end if;
  -- Anyone may read their own attendance. Reading somebody else's is a
  -- supervisor's business.
  if p_staff_id <> cs.staff_id and not app.staff_can('staff.view_performance') then
    raise exception 'you are not allowed to see someone else''s attendance'
      using errcode = 'insufficient_privilege';
  end if;

  -- Not a union with a limit: union all does not promise which row comes
  -- first, and a report that silently reads a different timezone on some
  -- runs is worse than one that fails.
  select b.timezone into v_tz
    from branches b where b.id = coalesce(st.branch_id, cs.branch_id);
  v_tz := coalesce(v_tz, 'Asia/Kolkata');

  v_to   := coalesce(p_to, (now() at time zone v_tz)::date);
  v_from := coalesce(p_from, v_to - 29);

  return query
  select
    (ds.started_at at time zone v_tz)::date,
    count(*)::integer,
    sum(greatest(0, (extract(epoch from
      (coalesce(ds.ended_at, now()) - ds.started_at)) / 60)::integer))::integer,
    min(ds.started_at),
    max(ds.ended_at),
    -- coalesce because bool_or over rows whose end_reason is all null
    -- returns null, and "we don't know" is not what the screen means.
    coalesce(bool_or(ds.end_reason = 'auto_timeout'), false),
    coalesce(bool_or(ds.end_reason = 'manager_ended'), false),
    -- At most one session per person is open at a time, so the first of
    -- the filtered array is that one, and null when the day is fully
    -- closed. Not min(): Postgres has no min(uuid), and plpgsql does not
    -- resolve a query's functions until it runs it, so applying this
    -- migration proved nothing — the test suite caught it.
    (array_agg(ds.id) filter (where ds.ended_at is null))[1]
  from staff_duty_sessions ds
  where ds.staff_id = p_staff_id
    and (ds.started_at at time zone v_tz)::date between v_from and v_to
  group by 1
  order by 1 desc;
end;
$function$;

-- A supervisor fixes what the clock got wrong, because they know what
-- actually happened and the clock does not.
create or replace function public.correct_duty_session(
  p_session_id uuid,
  p_started_at timestamptz,
  p_ended_at   timestamptz,
  p_reason     text
) returns jsonb
language plpgsql
security definer
set search_path to 'public', 'app', 'extensions'
as $function$
declare cs record; ds record; v_minutes integer;
begin
  select * into cs from app.current_staff();
  if cs.staff_id is null or not app.staff_can('staff.manage_duty') then
    raise exception 'you are not allowed to correct attendance'
      using errcode = 'insufficient_privilege';
  end if;
  select * into ds from staff_duty_sessions
   where id = p_session_id and restaurant_id = cs.restaurant_id;
  if not found then
    raise exception 'no such duty session' using errcode = 'no_data_found';
  end if;
  if coalesce(trim(p_reason), '') = '' then
    -- Hours are pay. Changing someone's pay without a note beside it is
    -- the thing an audit trail exists to prevent.
    raise exception 'say why these times are being changed'
      using errcode = 'invalid_parameter_value';
  end if;
  if p_ended_at is not null and p_ended_at < coalesce(p_started_at, ds.started_at) then
    raise exception 'that would have them leaving before they arrived'
      using errcode = 'invalid_parameter_value';
  end if;
  if coalesce(p_started_at, ds.started_at) > now() then
    raise exception 'that start time has not happened yet'
      using errcode = 'invalid_parameter_value';
  end if;

  update staff_duty_sessions
     set started_at = coalesce(p_started_at, started_at),
         ended_at   = coalesce(p_ended_at, ended_at),
         ended_by   = case when p_ended_at is not null then cs.staff_id else ended_by end,
         end_reason = case when p_ended_at is not null then 'manager_ended' else end_reason end,
         handover_notes = trim(p_reason)
   where id = p_session_id
  returning duration_minutes into v_minutes;

  -- If this closed a session the person is still "on" according to staff,
  -- that flag has to follow, or they stay on duty forever.
  if p_ended_at is not null then
    update staff
       set is_on_duty = false, duty_started_at = null, current_duty_session_id = null
     where id = ds.staff_id and current_duty_session_id = p_session_id;
  end if;

  return jsonb_build_object('session_id', p_session_id, 'duration_minutes', v_minutes);
end;
$function$;

-- A session past a plausible shift length is a forgotten toggle, not a
-- heroic double. Capped at the hours given, and marked as capped, so the
-- number is visibly not a measurement.
create or replace function app.sweep_stale_duty(p_max_hours integer default 16)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'app', 'extensions'
as $function$
declare v_n integer;
begin
  with capped as (
    update staff_duty_sessions
       set ended_at = started_at + make_interval(hours => p_max_hours),
           end_reason = 'auto_timeout'
     where ended_at is null
       and started_at < now() - make_interval(hours => p_max_hours)
    returning staff_id, id
  ), cleared as (
    update staff s set is_on_duty = false, duty_started_at = null,
                       current_duty_session_id = null
      from capped c
     where s.id = c.staff_id and s.current_duty_session_id = c.id
    returning 1
  )
  select count(*)::integer into v_n from capped;
  return jsonb_build_object('capped', v_n);
end;
$function$;

-- The business day has ended. Nobody is still on duty, whatever the toggle
-- says. 'shift_closed' is 0004's own word for this.
create or replace function app.close_duty_for_day(p_branch_id uuid, p_by uuid)
returns integer
language plpgsql
security definer
set search_path to 'public', 'app', 'extensions'
as $function$
declare v_n integer;
begin
  with closed as (
    update staff_duty_sessions
       set ended_at = now(), ended_by = p_by, end_reason = 'shift_closed'
     where branch_id = p_branch_id and ended_at is null
    returning staff_id, id
  ), cleared as (
    update staff s set is_on_duty = false, duty_started_at = null,
                       current_duty_session_id = null
      from closed c
     where s.id = c.staff_id and s.current_duty_session_id = c.id
    returning 1
  )
  select count(*)::integer into v_n from closed;
  return v_n;
end;
$function$;

revoke all on function app.sweep_stale_duty(integer) from public;
revoke all on function app.close_duty_for_day(uuid, uuid) from public;
revoke all on function public.staff_attendance(uuid, date, date) from public;
revoke all on function public.staff_attendance_days(uuid, date, date) from public;
revoke all on function public.correct_duty_session(uuid, timestamptz, timestamptz, text) from public;
grant execute on function public.staff_attendance(uuid, date, date) to authenticated;
grant execute on function public.staff_attendance_days(uuid, date, date) to authenticated;
grant execute on function public.correct_duty_session(uuid, timestamptz, timestamptz, text) to authenticated;

-- ---------------------------------------------------------------------
-- Wiring the two automatic closers into what already exists.
-- ---------------------------------------------------------------------

-- Both re-emitted from their own files' text, copied rather than retyped.
-- 0074's header records what happened the one time run_job was
-- reconstructed from memory.

create or replace view v_job_schedule
with (security_invoker = true)
as
select * from (values
  ('service_reminders',      30,   'Reminders and escalation for unanswered requests (15)'),
  ('push_queue',             20,   'Queue web push for fresh notifications (62)'),
  ('expired_approvals',      300,  'Close approvals nobody answered (47)'),
  ('integration_health',     300,  'Check each restaurant''s integrations (61)'),
  ('low_stock',              900,  'Low-stock alerts (50)'),
  ('subscription_lifecycle', 3600, 'Trial, past-due and suspension transitions (59)'),
  ('subscription_billing',   3600, 'Raise the next period''s invoice (58)'),
  ('stale_duty',             1800, 'Cap duty sessions nobody clocked out of (48)'),
  ('event_retention',        3600, 'Trim the realtime ledger (7)')
) as t(job_name, every_seconds, purpose);

grant select on v_job_schedule to authenticated;

create or replace function public.run_job(p_job_name text)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'app', 'extensions'
as $function$
declare
  v_run_id  bigint;
  v_result  jsonb;
  v_error   text;
begin
  insert into job_runs (job_name) values (p_job_name) returning id into v_run_id;

  begin
    v_result := case p_job_name
      when 'service_reminders'      then app.sweep_service_reminders()
      when 'push_queue'             then app.sweep_push_queue()
      when 'event_retention'        then app.sweep_event_retention()
      when 'expired_approvals'      then app.sweep_expired_approvals()
      when 'low_stock'              then app.sweep_low_stock()
      when 'subscription_lifecycle' then app.sweep_subscription_lifecycle()
      when 'subscription_billing'   then app.sweep_subscription_billing()
      when 'integration_health'     then app.sweep_integration_health()
      when 'stale_duty'             then app.sweep_stale_duty()
    end;

    if v_result is null then
      raise exception 'unknown job %', p_job_name
        using errcode = 'invalid_parameter_value', hint = 'unknown_job';
    end if;

    update job_runs
       set finished_at = now(), outcome = 'ok',
           affected = coalesce((v_result ->> 'affected')::integer, 0),
           detail = v_result
     where id = v_run_id;

    return v_result || jsonb_build_object('run_id', v_run_id, 'outcome', 'ok');

  exception when others then
    get stacked diagnostics v_error = message_text;
    -- The log row has to survive the failure, and an exception block rolls
    -- back to its own start — so the update below is the only statement in
    -- this transaction that remains, and it is the one that matters.
    --
    -- Returned, not re-raised: the worker's runJob treats a thrown error as
    -- "the call never landed" and says so in the log. A sweep that failed
    -- on its own is a different fact, and job_runs is where it goes.
    update job_runs
       set finished_at = now(), outcome = 'failed', error_message = v_error
     where id = v_run_id;
    return jsonb_build_object('run_id', v_run_id, 'outcome', 'failed', 'error', v_error);
  end;
end;
$function$;


create or replace function public.close_day(
  p_branch_id    uuid,
  p_date         date default null,
  p_force_reason text default null,
  p_notes        text default null
) returns jsonb
language plpgsql
security definer
set search_path to 'public', 'app', 'extensions'
as $function$
declare
  cs       record;
  b        record;
  v_date   date;
  pre      jsonb;
  blockers jsonb;
  v_blocked boolean;
  v_variance bigint;
  v_id     uuid;
begin
  select * into cs from app.current_staff();
  if cs.staff_id is null or not app.staff_can('ops.daily_closing') then
    raise exception 'you are not allowed to close the day'
      using errcode = 'insufficient_privilege';
  end if;
  select * into b from branches where id = p_branch_id and restaurant_id = cs.restaurant_id;
  if not found then
    raise exception 'no such branch' using errcode = 'no_data_found';
  end if;
  v_date := coalesce(p_date, (now() at time zone b.timezone)::date);

  if exists (select 1 from daily_closings
              where branch_id = p_branch_id and business_date = v_date) then
    -- The snapshot is the point. Closing twice would either overwrite the
    -- frozen numbers or quietly do nothing, and both are worse than saying so.
    raise exception 'this day is already closed'
      using errcode = 'unique_violation', hint = 'day_already_closed';
  end if;

  -- The same function the screen read, so the snapshot cannot disagree with
  -- what the person was looking at when they pressed the button.
  pre := public.day_close_preview(p_branch_id, v_date);
  blockers := pre -> 'blockers';
  v_blocked := (blockers ->> 'open_sessions')::int > 0
            or (blockers ->> 'unpaid_invoices')::int > 0
            or (blockers ->> 'open_shifts')::int > 0
            or (blockers ->> 'pending_verifications')::int > 0;

  if v_blocked and coalesce(trim(p_force_reason), '') = '' then
    raise exception 'the day is not finished: % open tables, % unpaid bills, % open shifts, % claims to verify',
      blockers ->> 'open_sessions', blockers ->> 'unpaid_invoices',
      blockers ->> 'open_shifts', blockers ->> 'pending_verifications'
      using errcode = 'invalid_parameter_value', hint = 'day_not_finished';
  end if;

  select coalesce(sum(s.variance_paise), 0) into v_variance
    from shifts s
   where s.branch_id = p_branch_id and s.shift_date = v_date and s.status = 'closed';

  insert into daily_closings (
    restaurant_id, branch_id, business_date,
    gross_sales_paise, discounts_paise, complimentary_paise, tax_paise,
    service_charge_paise, net_sales_paise,
    upi_collected_paise, cash_collected_paise, other_collected_paise,
    orders_count, covers_count, average_order_paise,
    open_sessions_count, unpaid_invoices_count, unpaid_amount_paise,
    unresolved_complaints_count, pending_verifications_count,
    cash_variance_paise, closed_by, forced_close, force_reason, notes
  ) values (
    cs.restaurant_id, p_branch_id, v_date,
    (pre -> 'sales' ->> 'gross_paise')::bigint,
    (pre -> 'sales' ->> 'discounts_paise')::bigint,
    (pre -> 'sales' ->> 'complimentary_paise')::bigint,
    (pre -> 'sales' ->> 'tax_paise')::bigint,
    (pre -> 'sales' ->> 'service_charge_paise')::bigint,
    (pre -> 'sales' ->> 'net_paise')::bigint,
    (pre -> 'collections' ->> 'upi_paise')::bigint,
    (pre -> 'collections' ->> 'cash_paise')::bigint,
    (pre -> 'collections' ->> 'other_paise')::bigint,
    (pre -> 'sales' ->> 'invoices')::int,
    (pre ->> 'covers')::int,
    case when (pre -> 'sales' ->> 'invoices')::int > 0
         then (pre -> 'sales' ->> 'net_paise')::bigint / (pre -> 'sales' ->> 'invoices')::int
         else 0 end,
    (blockers ->> 'open_sessions')::int,
    (blockers ->> 'unpaid_invoices')::int,
    (blockers ->> 'unpaid_amount_paise')::bigint,
    (blockers ->> 'unresolved_complaints')::int,
    (blockers ->> 'pending_verifications')::int,
    v_variance, cs.staff_id,
    v_blocked, nullif(trim(p_force_reason), ''), p_notes
  ) returning id into v_id;

  -- The business day has ended. Anybody still showing as on duty forgot to
  -- toggle off, and their hours should stop here rather than run into
  -- tomorrow. 0004 named this end_reason 'shift_closed' and nothing had
  -- ever set it.
  perform app.close_duty_for_day(p_branch_id, cs.staff_id);

  return jsonb_build_object('closing_id', v_id, 'business_date', v_date,
                            'forced', v_blocked,
                            'net_sales_paise', (pre -> 'sales' ->> 'net_paise')::bigint,
                            'cash_variance_paise', v_variance);
end;
$function$;

revoke all on function public.close_day(uuid, date, text, text) from public;
grant execute on function public.close_day(uuid, date, text, text) to authenticated;
