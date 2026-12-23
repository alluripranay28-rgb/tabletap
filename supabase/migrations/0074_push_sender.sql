-- 0074 — push notifications actually leave the building (module 62).
--
-- push_subscriptions has existed since 0009 with somewhere to put a device
-- and nothing to send to it. notification_deliveries has existed just as
-- long with policies, indexes and no writer at all: a queue with neither a
-- producer nor a consumer. This is both.
--
-- WHAT A DELIVERY ROW IS
--
-- One row per notification per channel, not per device. A waiter with a
-- phone and a tablet has two subscriptions and one delivery row, and the
-- row says whether the notification reached that person. Per-device health
-- lives on push_subscriptions.failure_count and last_success_at, which 0009
-- put there for exactly this. That split is why a dead tablet in a drawer
-- does not make every notification look failed.
--
-- WHY ONLY FRESH NOTIFICATIONS
--
-- The sweep looks back ten minutes and no further. After an outage the
-- queue holds notifications whose moment has passed, and "table 4 is
-- waiting" buzzing a phone an hour late is worse than silence: it is a
-- claim about now that is not true. The in-app list still has them, with
-- their real times. A notification older than the window is marked skipped
-- rather than left queued forever, so the queue cannot grow without bound
-- and so the reason is on the record.

-- A fourth state. Claiming a batch and marking it 'sent' before it has been
-- sent would put a lie in the table for as long as the request takes, and a
-- worker killed mid-flight would leave that lie permanent.
alter table notification_deliveries drop constraint if exists notification_deliveries_status_check;
alter table notification_deliveries add constraint notification_deliveries_status_check
  check (status in ('queued','sending','sent','delivered','failed','skipped'));

-- One push per notification, enforced rather than remembered. Without this
-- a sweep that overlaps itself — or two workers — sends twice, and the
-- person's phone is where that shows up.
create unique index if not exists notification_deliveries_once_idx
  on notification_deliveries (notification_id, channel);

-- ---------------------------------------------------------------------
-- The producer.
-- ---------------------------------------------------------------------
create or replace function app.sweep_push_queue()
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'app', 'extensions'
as $function$
declare v_queued integer; v_skipped integer;
begin
  with wanted as (
    select n.id
      from notifications n
     where n.recipient_staff_id is not null
       and n.read_at is null and n.acknowledged_at is null and n.dismissed_at is null
       and n.created_at > now() - interval '10 minutes'
       and exists (
         select 1 from push_subscriptions s
          where s.staff_id = n.recipient_staff_id
            and s.is_active
            and (s.muted_until is null or s.muted_until <= now())
       )
  )
  insert into notification_deliveries (notification_id, channel, status)
  select w.id, 'web_push', 'queued' from wanted w
  on conflict (notification_id, channel) do nothing;
  get diagnostics v_queued = row_count;

  -- Anything that sat in the queue past its usefulness is closed out with a
  -- reason, not left to be sent late by a worker that comes back.
  update notification_deliveries d
     set status = 'skipped', error_code = 'stale',
         error_detail = 'queued longer than the ten minutes a push is worth'
    from notifications n
   where n.id = d.notification_id
     and d.channel = 'web_push'
     and d.status in ('queued','sending')
     and n.created_at < now() - interval '10 minutes';
  get diagnostics v_skipped = row_count;

  return jsonb_build_object('affected', v_queued, 'queued', v_queued, 'skipped', v_skipped);
end;
$function$;

-- ---------------------------------------------------------------------
-- The consumer's half: claim a batch, with everything needed to send it.
--
-- IN public, NOT app. The worker reaches these over PostgREST, which only
-- exposes the public schema — a function in app. is simply not callable by
-- supabase.rpc(), and the first version of this file put all three there
-- and got "could not find the function in the schema cache" the moment it
-- was driven. What keeps them from the restaurant's staff is the GRANT
-- below: service_role and nobody else, checked by Postgres before the body
-- runs. The schema was never the gate.
-- ---------------------------------------------------------------------
create or replace function public.claim_push_batch(p_limit integer default 50)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'app', 'extensions'
as $function$
declare v_out jsonb;
begin
  with claimed as (
    select d.id
      from notification_deliveries d
     where d.channel = 'web_push' and d.status = 'queued'
     order by d.queued_at
     limit greatest(1, least(p_limit, 500))
     -- Two workers must not pick the same row. The lock is held for this
     -- statement only, which is enough because the update below moves the
     -- row out of 'queued' before the lock goes.
       for update skip locked
  ), moved as (
    update notification_deliveries d
       set status = 'sending', attempt = d.attempt + 1
      from claimed c where d.id = c.id
      returning d.id, d.notification_id
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           'delivery_id', m.id,
           'title', n.title,
           'body', n.body,
           'priority', n.priority,
           'deep_link', n.deep_link,
           'event_key', n.event_key,
           'devices', (
             select coalesce(jsonb_agg(jsonb_build_object(
                      'id', s.id, 'endpoint', s.endpoint,
                      'p256dh', s.p256dh, 'auth', s.auth_secret)), '[]'::jsonb)
               from push_subscriptions s
              where s.staff_id = n.recipient_staff_id
                and s.is_active
                and s.p256dh is not null and s.auth_secret is not null
                and (s.muted_until is null or s.muted_until <= now())
           ))), '[]'::jsonb)
    into v_out
    from moved m join notifications n on n.id = m.notification_id;

  return v_out;
end;
$function$;

-- ---------------------------------------------------------------------
-- The consumer's other half: what happened.
-- ---------------------------------------------------------------------
create or replace function public.record_push_result(
  p_delivery_id  bigint,
  p_sent         integer,
  p_error_code   text default null,
  p_error_detail text default null,
  p_gone         uuid[] default '{}',
  p_succeeded    uuid[] default '{}'
) returns void
language plpgsql
security definer
set search_path to 'public', 'app', 'extensions'
as $function$
begin
  update notification_deliveries
     set status = case when p_sent > 0 then 'sent' else 'failed' end,
         sent_at = case when p_sent > 0 then now() else sent_at end,
         error_code = p_error_code, error_detail = left(p_error_detail, 500)
   where id = p_delivery_id;

  -- A push service answering 404 or 410 is telling us the subscription is
  -- finished — the app was uninstalled, or the browser rotated it. Keeping
  -- it would mean failing against that endpoint forever, so it is retired
  -- here rather than counted up to some threshold.
  update push_subscriptions
     set is_active = false, updated_at = now()
   where id = any(p_gone);

  update push_subscriptions
     set last_success_at = now(), failure_count = 0, updated_at = now()
   where id = any(p_succeeded);
end;
$function$;

-- The per-device failure count. The caller knows which devices it tried and
-- how each one answered, so it passes the failures in rather than having
-- this work them out by subtracting two arrays from a third — which is both
-- slower and a thing SQL's any() does not actually mean.
--
-- Give up at ten. A phone that is merely switched off comes back; one that
-- never does should stop being attempted.
create or replace function public.record_push_failures(p_failed uuid[])
returns void
language sql
security definer
set search_path to 'public', 'app', 'extensions'
as $function$
  update push_subscriptions
     set failure_count = failure_count + 1,
         is_active = case when failure_count + 1 >= 10 then false else is_active end,
         updated_at = now()
   where id = any(p_failed);
$function$;

-- ---------------------------------------------------------------------
-- A device registers itself.
-- ---------------------------------------------------------------------
create or replace function public.save_push_subscription(
  p_endpoint     text,
  p_p256dh       text,
  p_auth         text,
  p_device_label text default null,
  p_platform     text default 'web'
) returns jsonb
language plpgsql
security definer
set search_path to 'public', 'app', 'extensions'
as $function$
declare cs record; v_id uuid;
begin
  select * into cs from app.current_staff();
  if cs.staff_id is null then
    raise exception 'only staff can register a device for notifications'
      using errcode = 'insufficient_privilege';
  end if;
  if p_endpoint is null or p_p256dh is null or p_auth is null then
    raise exception 'a subscription needs its endpoint and both keys'
      using errcode = 'invalid_parameter_value';
  end if;

  -- The endpoint is unique across the table, so the same browser
  -- re-subscribing updates its row rather than making a second one. It can
  -- also change hands: a shared tablet logged in as somebody else must end
  -- up pointing at that somebody, which is why staff_id is in the update.
  insert into push_subscriptions (restaurant_id, staff_id, platform, endpoint,
                                  p256dh, auth_secret, device_label)
  values (cs.restaurant_id, cs.staff_id, p_platform, p_endpoint,
          p_p256dh, p_auth, p_device_label)
  on conflict (endpoint) do update
     set staff_id = excluded.staff_id,
         restaurant_id = excluded.restaurant_id,
         p256dh = excluded.p256dh,
         auth_secret = excluded.auth_secret,
         device_label = coalesce(excluded.device_label, push_subscriptions.device_label),
         is_active = true, failure_count = 0, updated_at = now()
  returning id into v_id;

  return jsonb_build_object('subscription_id', v_id);
end;
$function$;

create or replace function public.remove_push_subscription(p_endpoint text)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'app', 'extensions'
as $function$
declare cs record; v_n integer;
begin
  select * into cs from app.current_staff();
  if cs.staff_id is null then
    raise exception 'not signed in' using errcode = 'insufficient_privilege';
  end if;
  -- Deactivated, not deleted: the row is how we know this device used to be
  -- someone's, and 0055 already treats these as operational plumbing.
  update push_subscriptions
     set is_active = false, updated_at = now()
   where endpoint = p_endpoint and staff_id = cs.staff_id;
  get diagnostics v_n = row_count;
  return jsonb_build_object('removed', v_n);
end;
$function$;

-- A staff member silencing their own device for a while (module 15's mute,
-- which 0009 made room for and nothing used).
create or replace function public.mute_push_subscription(
  p_endpoint text, p_minutes integer
) returns jsonb
language plpgsql
security definer
set search_path to 'public', 'app', 'extensions'
as $function$
declare cs record; v_until timestamptz;
begin
  select * into cs from app.current_staff();
  if cs.staff_id is null then
    raise exception 'not signed in' using errcode = 'insufficient_privilege';
  end if;
  v_until := case when coalesce(p_minutes, 0) <= 0 then null
                  else now() + make_interval(mins => least(p_minutes, 720)) end;
  update push_subscriptions
     set muted_until = v_until, updated_at = now()
   where endpoint = p_endpoint and staff_id = cs.staff_id;
  return jsonb_build_object('muted_until', v_until);
end;
$function$;

-- ---------------------------------------------------------------------
-- Wiring: the sweep joins the schedule and the runner.
-- ---------------------------------------------------------------------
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
  ('event_retention',        3600, 'Trim the realtime ledger (7)')
) as t(job_name, every_seconds, purpose);
grant select on v_job_schedule to authenticated;

-- Re-emitted from 0067 with ONE line added, the push_queue arm. Everything
-- else is 0067's text, copied rather than retyped: a first attempt here
-- reconstructed the exception block from memory and got all three details
-- wrong — 'error' for an outcome the CHECK does not allow, detail instead
-- of error_message, and a re-raise where the worker expects a return.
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

revoke all on function public.run_job(text) from public, authenticated, anon;
grant execute on function public.run_job(text) to service_role;

revoke all on function public.save_push_subscription(text, text, text, text, text) from public;
revoke all on function public.remove_push_subscription(text) from public;
revoke all on function public.mute_push_subscription(text, integer) from public;
grant execute on function public.save_push_subscription(text, text, text, text, text) to authenticated;
grant execute on function public.remove_push_subscription(text) to authenticated;
grant execute on function public.mute_push_subscription(text, integer) to authenticated;

-- The worker reaches these as service_role, which bypasses RLS but not a
-- missing GRANT; naming them explicitly is what keeps `authenticated` out.
revoke all on function public.claim_push_batch(integer) from public, authenticated, anon;
revoke all on function public.record_push_result(bigint, integer, text, text, uuid[], uuid[])
  from public, authenticated, anon;
revoke all on function public.record_push_failures(uuid[]) from public, authenticated, anon;
grant execute on function public.claim_push_batch(integer) to service_role;
grant execute on function public.record_push_result(bigint, integer, text, text, uuid[], uuid[])
  to service_role;
grant execute on function public.record_push_failures(uuid[]) to service_role;

-- Any earlier copy in app., from the version of this file that put them
-- where PostgREST cannot see them.
drop function if exists app.claim_push_batch(integer);
drop function if exists app.record_push_result(bigint, integer, text, text, uuid[], uuid[]);
drop function if exists app.record_push_failures(uuid[]);
