-- 0066 — integration health checks (modules 61, 69).
--
-- integration_health_checks has had a schema since 0015 and nothing has ever
-- written a row. The last of the unwired tables.
--
-- THE IDEA THAT MAKES THIS WORTH HAVING
--
-- Every one of the six kinds can be judged from evidence the database
-- already holds. A WhatsApp connection that is sending has recent sent rows
-- and no run of failures; a print agent that is alive has a recent
-- heartbeat; a POS that is working has consecutive_failures at zero. So this
-- is a SQL sweep, not a fleet of network probes — no credentials, no
-- outbound calls, nothing to time out, and it tells the truth about the last
-- hour rather than about one synthetic request made just now.
--
-- A probe would answer "can I reach the vendor this instant". The owner's
-- actual question is "are my guests getting their messages", and the queue
-- answers that better than a ping does.
--
-- WHAT IT DELIBERATELY DOES NOT CHECK
--
-- 'storage' is in the kind list and is not checked here: proving object
-- storage works means writing an object and reading it back, which is a
-- network round trip and belongs in the worker, not in SQL. A row claiming
-- storage is 'ok' on no evidence would be worse than no row, so none is
-- written.

create or replace function app.sweep_integration_health()
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'app', 'extensions'
as $function$
declare n integer := 0; v integer;
begin
  -- WhatsApp: a connection's own state first, then whether messages are
  -- actually getting out. A 'connected' row that has failed its last twenty
  -- sends is not healthy, whatever the column says.
  insert into integration_health_checks (restaurant_id, branch_id, integration_kind,
                                         subject_id, status, detail)
  select c.restaurant_id, c.branch_id, 'whatsapp', c.id,
         case
           when c.connection_status <> 'connected' then 'error'
           when c.phone_number_id is null then 'error'
           when c.token_expires_at is not null
                and c.token_expires_at < now() + interval '7 days' then 'degraded'
           when f.failed > 0 and f.failed >= greatest(f.total, 1) / 2 then 'error'
           when f.failed > 0 then 'degraded'
           else 'ok'
         end,
         case
           when c.connection_status <> 'connected'
             then format('The connection is %s.', c.connection_status)
           when c.phone_number_id is null then 'No sending number is set.'
           when c.token_expires_at is not null
                and c.token_expires_at < now() + interval '7 days'
             then format('The access token expires on %s.', c.token_expires_at::date)
           when f.failed > 0
             then format('%s of the last %s messages failed.', f.failed, f.total)
           else format('%s messages sent in the last 24 hours.', f.total)
         end
    from whatsapp_connections c
    cross join lateral (
      select count(*) filter (where m.status in ('failed', 'skipped_disabled')) as failed,
             count(*) as total
        from whatsapp_messages m
       where m.connection_id = c.id and m.queued_at > now() - interval '24 hours'
    ) f;
  get diagnostics v = row_count; n := n + v;

  -- Print agents: the heartbeat, which is the only thing that distinguishes
  -- a quiet restaurant from a switched-off PC.
  insert into integration_health_checks (restaurant_id, branch_id, integration_kind,
                                         subject_id, status, detail)
  select a.restaurant_id, a.branch_id, 'print_agent', a.id,
         case
           when a.last_heartbeat_at is null then 'error'
           when a.last_heartbeat_at < now() - interval '10 minutes' then 'error'
           when a.last_heartbeat_at < now() - interval '2 minutes' then 'degraded'
           when a.last_error is not null then 'degraded'
           when q.waiting > 20 then 'degraded'
           else 'ok'
         end,
         case
           when a.last_heartbeat_at is null then 'It has never checked in.'
           when a.last_heartbeat_at < now() - interval '2 minutes'
             then format('Last heard from %s ago.',
                         date_trunc('second', now() - a.last_heartbeat_at))
           when a.last_error is not null then a.last_error
           when q.waiting > 20 then format('%s jobs are waiting.', q.waiting)
           else 'Printing normally.'
         end
    from print_agents a
    cross join lateral (
      select count(*) filter (where j.status = 'queued') as waiting
        from print_jobs j where j.agent_id = a.id
    ) q
   where a.is_active;
  get diagnostics v = row_count; n := n + v;

  -- POS: its own failure run, plus a backlog that is not moving. A queue
  -- with old pending rows and no failures means nothing is draining it,
  -- which no single field records.
  insert into integration_health_checks (restaurant_id, branch_id, integration_kind,
                                         subject_id, status, detail)
  select p.restaurant_id, p.branch_id, 'pos', p.id,
         case
           when p.status = 'error' then 'error'
           when q.stale > 0 then 'error'
           when p.status = 'degraded' or q.pending > 50 then 'degraded'
           else 'ok'
         end,
         case
           when p.status = 'error'
             then coalesce(p.last_error_detail,
                           format('%s failures in a row.', p.consecutive_failures))
           when q.stale > 0
             then format('%s bills have been waiting over an hour.', q.stale)
           when q.pending > 50 then format('%s bills waiting.', q.pending)
           else format('%s bills sent.', q.synced)
         end
    from pos_integrations p
    cross join lateral (
      select count(*) filter (where r.status = 'pending') as pending,
             count(*) filter (where r.status = 'pending'
                                and r.created_at < now() - interval '1 hour') as stale,
             count(*) filter (where r.status = 'synced') as synced
        from pos_sync_records r where r.integration_id = p.id
    ) q
   where p.is_enabled and p.mode in ('api_push', 'webhook');
  get diagnostics v = row_count; n := n + v;

  -- UPI: not a network check at all. The question is whether a guest
  -- scanning the QR would reach a real payee, and that is answerable from
  -- the configuration itself.
  --
  -- It deliberately does NOT check for a blank or malformed UPI ID, which
  -- was the first thing written here: upi_configs already enforces
  -- '^[a-zA-Z0-9._-]{2,64}@[a-zA-Z]{2,32}$' as a CHECK, so such a row
  -- cannot exist and the branch was dead code dressed up as a safeguard.
  -- What can actually be wrong is UPI being switched off while the menu
  -- still offers it, a missing payee name, and payments nobody is checking.
  insert into integration_health_checks (restaurant_id, branch_id, integration_kind,
                                         subject_id, status, detail)
  select u.restaurant_id, u.branch_id, 'upi_config', u.id,
         case
           when not u.upi_enabled and not u.cash_enabled then 'error'
           when not u.upi_enabled then 'degraded'
           when coalesce(btrim(u.payee_name), '') = '' then 'degraded'
           when w.unverified > 5 then 'degraded'
           else 'ok'
         end,
         case
           when not u.upi_enabled and not u.cash_enabled
             then 'Neither UPI nor cash is switched on, so no bill can be paid.'
           when not u.upi_enabled then 'UPI is switched off; only cash is accepted.'
           when coalesce(btrim(u.payee_name), '') = ''
             then 'No payee name, so guests see only the UPI ID.'
           when w.unverified > 5
             then format('%s payments are waiting to be checked.', w.unverified)
           else 'Accepting UPI.'
         end
    from upi_configs u
    cross join lateral (
      select count(*) as unverified from payments p
       where p.restaurant_id = u.restaurant_id
         and p.method = 'upi' and p.status = 'awaiting_verification'
         and p.created_at > now() - interval '24 hours'
    ) w
   where u.is_current;
  get diagnostics v = row_count; n := n + v;

  -- Push: a subscription that keeps failing is a staff phone that has
  -- stopped being told anything, which nobody notices until a table waits.
  insert into integration_health_checks (restaurant_id, branch_id, integration_kind,
                                         subject_id, status, detail)
  select d.restaurant_id, null, 'push', null,
         case when d.dead = 0 then 'ok'
              when d.dead >= greatest(d.total, 1) / 2 then 'error'
              else 'degraded' end,
         case when d.dead = 0 then format('%s devices subscribed.', d.total)
              else format('%s of %s devices are no longer reachable.', d.dead, d.total) end
    from (
      -- Grouped by restaurant alone: a push subscription belongs to a
      -- staff member, who has a branch, but the subscription itself does
      -- not, and inventing one here would be a guess.
      select s.restaurant_id,
             count(*) as total,
             count(*) filter (where not s.is_active) as dead
        from push_subscriptions s
       group by s.restaurant_id
    ) d;
  get diagnostics v = row_count; n := n + v;

  -- Yesterday's answers are not evidence about today, and this table would
  -- grow without bound. A week is enough to see a pattern.
  delete from integration_health_checks where checked_at < now() - interval '7 days';

  return jsonb_build_object('affected', n);
end;
$function$;

-- Register it with the dispatcher. CASE has to be re-emitted to add a branch;
-- the sweeps themselves are untouched.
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
  if not app.is_platform_admin() then
    raise exception 'only the platform may run jobs'
      using errcode = 'insufficient_privilege';
  end if;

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
    update job_runs
       set finished_at = now(), outcome = 'failed', error_message = v_error
     where id = v_run_id;
    return jsonb_build_object('run_id', v_run_id, 'outcome', 'failed', 'error', v_error);
  end;
end;
$$;

drop view if exists v_job_schedule;
create view v_job_schedule
with (security_invoker = true)
as
select * from (values
  ('service_reminders',      30,   'Reminders and escalation for unanswered requests (15)'),
  ('expired_approvals',      300,  'Close approvals nobody answered (47)'),
  ('low_stock',              900,  'Low-stock alerts (50)'),
  ('subscription_lifecycle', 3600, 'Trial, past-due and suspension transitions (59)'),
  ('subscription_billing',   3600, 'Raise the next period''s invoice (58)'),
  ('event_retention',        3600, 'Trim the realtime ledger (7)'),
  -- Five minutes: often enough that a dead print agent is noticed before the
  -- dinner rush, rare enough that the sweep is never the load.
  ('integration_health',     300,  'Judge every integration from its own evidence (61, 69)')
) as s(job_name, every_seconds, purpose);

grant select on v_job_schedule to authenticated;

-- The latest answer per integration, which is what a screen wants. The
-- history stays in the table for anyone asking how long it has been broken.
create or replace view v_integration_health
with (security_invoker = true) as
select distinct on (h.integration_kind, h.subject_id)
       h.restaurant_id, h.branch_id, h.integration_kind, h.subject_id,
       h.status, h.detail, h.latency_ms, h.checked_at
  from integration_health_checks h
 order by h.integration_kind, h.subject_id, h.checked_at desc;

grant select on v_integration_health to authenticated;

revoke all on function app.sweep_integration_health() from public;
