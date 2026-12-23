-- 0067 — the worker could not run a single job.
--
-- app.is_platform_admin() asks whether auth.uid() is a row in
-- platform_admins. The worker runs under the service role, which has no
-- auth.uid(), so run_job refused everything it tried:
--
--   {"level":"error","message":"job could not be started",
--    "job":"service_reminders","reason":"only the platform may run jobs"}
--
-- Every sweep, on the live database, since the runner was written: service
-- reminders and escalation (15), expired approvals (47), low stock (50),
-- subscription lifecycle (59), subscription billing (58), event retention
-- (7). job_runs had zero rows, which was the clue — not a quiet log, an
-- empty table. The suite passed because it calls run_job while impersonating
-- a real platform_admins row, which is the one principal the worker never
-- is. Same shape as 0065: the harness exercises a caller production has not
-- got.
--
-- WHAT WAS TRIED FIRST, AND WHY IT IS NOT HERE
--
-- Reading the caller's role inside the function. Two things ruled it out,
-- both measured rather than assumed:
--
--   current_user  inside a SECURITY DEFINER function is the function's
--                 OWNER — 'postgres' — not the caller, so the check was
--                 simply dead.
--   current_setting('role')  does name the caller, but it is a GUC, and a
--                 session that can reach SET ROLE can name itself anything.
--                 Authorisation that a caller can assign to itself is not
--                 authorisation.
--
-- WHAT IS HERE INSTEAD
--
-- The GRANT is the gate. Nothing but the worker calls run_job — the web app
-- never does — so EXECUTE comes away from `authenticated` and stays with
-- service_role alone. A grant cannot be spoofed by setting a variable, and
-- Postgres checks it before the body runs.
--
-- This gives the service role no access it lacked: it bypasses row-level
-- security entirely and can already read and write every tenant's tables
-- directly. What it gains is the front door, which records the run in
-- job_runs and catches a failing sweep so one bad job does not stop the
-- rest.
revoke execute on function run_job(text) from authenticated;

-- And the body's own check goes, because it can no longer be satisfied by
-- the only caller there is. Stating that plainly is better than leaving a
-- guard that reads like protection and refuses the worker.
create or replace function run_job(p_job_name text)
returns jsonb
language plpgsql
security definer
set search_path = public, app
as $$
declare
  v_run_id  bigint;
  v_result  jsonb;
  v_error   text;
begin
  -- No principal check in here. EXECUTE on this function is granted to
  -- service_role and nobody else, which Postgres enforces before this line
  -- runs; re-testing it from inside would mean reading a caller-settable
  -- variable, which is worse than not testing it. If a human operator ever
  -- needs to start a sweep by hand, give them a wrapper that checks
  -- app.is_platform_admin() and calls this.
  insert into job_runs (job_name) values (p_job_name) returning id into v_run_id;

  begin
    v_result := case p_job_name
      when 'service_reminders'      then app.sweep_service_reminders()
      when 'event_retention'        then app.sweep_event_retention()
      when 'expired_approvals'      then app.sweep_expired_approvals()
      when 'low_stock'              then app.sweep_low_stock()
      when 'subscription_lifecycle' then app.sweep_subscription_lifecycle()
      when 'subscription_billing'   then app.sweep_subscription_billing()
      when 'integration_health'     then app.sweep_integration_health()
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
    update job_runs
       set finished_at = now(), outcome = 'failed', error_message = v_error
     where id = v_run_id;
    return jsonb_build_object('run_id', v_run_id, 'outcome', 'failed', 'error', v_error);
  end;
end;
$$;

-- The human operator's door, which taking EXECUTE away from `authenticated`
-- would otherwise have closed without saying so. A platform admin starting a
-- sweep by hand is a real thing to want — after fixing whatever broke it —
-- and this keeps that while leaving the worker's path ungated by anything a
-- caller can set. It is SECURITY DEFINER and owned by the same role as
-- run_job, so it may call it even though its own caller may not.
create or replace function public.run_job_now(p_job_name text)
returns jsonb
language plpgsql
security definer
set search_path = public, app
as $function$
begin
  if not app.is_platform_admin() then
    raise exception 'only the platform may run jobs'
      using errcode = 'insufficient_privilege';
  end if;
  return run_job(p_job_name);
end;
$function$;

revoke all on function run_job(text) from public;
revoke execute on function run_job(text) from anon;
revoke execute on function run_job(text) from authenticated;
grant execute on function run_job(text) to service_role;

revoke all on function public.run_job_now(text) from public;
grant execute on function public.run_job_now(text) to authenticated;
