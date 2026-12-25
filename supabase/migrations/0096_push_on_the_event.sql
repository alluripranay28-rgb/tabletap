-- =====================================================================
-- 0096 — A push goes when the event happens, not when a clock comes round
--
-- WHERE THE TEN SECONDS WENT
--
-- There were two clocks in series between a waiter being notified and
-- their phone buzzing:
--
--   1. app.sweep_push_queue, on the worker's schedule, turned fresh
--      notifications into queued web_push deliveries.      every 20s
--   2. the worker's own push drain claimed those and sent them. every 10s
--
-- Worst case 30 seconds, average about 15, and neither clock knows an
-- event has happened — each only finds out by looking. 0095 cut the first
-- to five seconds, which helped and did not fix it: five plus ten is
-- still a clock, and a waiter told ten seconds late has already walked
-- past the table.
--
-- WHAT REPLACES THEM
--
-- The notification's own INSERT queues its delivery, in the same
-- transaction, and then says so on a private topic the worker is sitting
-- on. The worker is not polling for it; it is already connected and is
-- handed the message. Nothing waits for a clock.
--
-- THE SWEEPS ARE NOT DELETED, AND THAT IS DELIBERATE
--
-- A broadcast is fire-and-forget: nothing retries a dropped one. If the
-- only path to a phone were the broadcast, a single lost message would be
-- a push that is never sent at all — not late, never. So both sweeps stay
-- as a net, slowed right down to once a minute, where they catch what the
-- event path dropped and otherwise find nothing to do. They are no longer
-- how a push gets sent; they are how one stops being lost.
-- =====================================================================

-- --- 1. queue it and announce it, on the insert ----------------------
create or replace function app.queue_and_announce_push()
returns trigger
language plpgsql
security definer
set search_path = public, app
as $$
declare
  v_wanted boolean;
begin
  -- TWO blocks, not one, and the reason is easy to get wrong: a plpgsql
  -- `begin ... exception` is a savepoint, so an exception rolls back
  -- everything inside that block. With the queueing and the announcing in
  -- one block, a realtime.send that raised would also undo the delivery
  -- row it was announcing — the push would be neither sent nor queued,
  -- and only the minute net would save it. They fail separately now.
  begin
    -- The same test app.sweep_push_queue makes, applied to one row: a
    -- staff recipient, nothing already read or dealt with, and a device
    -- that is subscribed and not muted. Deciding it here and in the sweep
    -- is one rule in two places, which is how rules go stale — but the
    -- alternative is a sweep that cannot work without the trigger, and a
    -- net that depends on the thing it is catching is not a net.
    if new.recipient_staff_id is not null
       and new.read_at is null
       and new.acknowledged_at is null
       and new.dismissed_at is null
       -- The sweep's freshness rule, and it belongs here too. A row
       -- written with an old created_at — a replay, an import, a reminder
       -- carrying the original moment — must not buzz a phone. "Table 4 is
       -- waiting", arriving forty-five minutes late, is a claim about now
       -- that is not true. In ordinary use created_at is now() and this
       -- costs nothing; the one existing test that covers it is what found
       -- this missing.
       and new.created_at > now() - interval '10 minutes'
       and exists (
         select 1 from push_subscriptions s
          where s.staff_id = new.recipient_staff_id
            and s.is_active
            and (s.muted_until is null or s.muted_until <= now())
       )
    then
      insert into notification_deliveries (notification_id, channel, status)
      values (new.id, 'web_push', 'queued')
      on conflict (notification_id, channel) do nothing;
      v_wanted := true;
    else
      v_wanted := false;
    end if;
  exception when others then
    -- A notification must never fail because its push could not be
    -- queued. Late beats lost, and lost beats an order that did not save.
    v_wanted := false;
  end;

  if v_wanted then
    begin
      -- Announced inside the same transaction, so the worker cannot be
      -- told about a delivery row that a rollback is about to take away.
      perform realtime.send(
        jsonb_build_object('notification_id', new.id, 'event_key', new.event_key),
        'send',
        'worker:push',
        true   -- private: no client policy names this topic, so only the
               -- service role can hear it
      );
    exception when others then
      -- No realtime on this database, or it refused. The delivery row
      -- above survives, because it is in the other block, and the net
      -- picks it up within the minute.
      null;
    end;
  end if;
  return null;
end
$$;

revoke all on function app.queue_and_announce_push() from public;

drop trigger if exists notifications_push_now on notifications;
create trigger notifications_push_now
  after insert on notifications
  for each row execute function app.queue_and_announce_push();

-- --- 1b. do not buzz about something already read --------------------
--
-- This rule existed before and was kept by accident. The sweep ran up to
-- twenty seconds after the notification, so anything the person had
-- already seen on their screen in that gap was never queued. Queueing on
-- the insert takes that gap away — and with it, the protection.
--
-- So the rule moves to the last possible moment instead, which is where it
-- always belonged: the claim. A delivery whose notification has since been
-- read, acknowledged or dismissed is closed out with a reason rather than
-- sent. Buzzing a phone about something the person is looking at is the
-- fastest way to teach them to turn notifications off.
--
-- Everything else in this function is copied unchanged from 0074.
create or replace function public.claim_push_batch(p_limit integer default 50)
returns jsonb
language plpgsql
security definer
set search_path to 'public', 'app', 'extensions'
as $function$
declare v_out jsonb;
begin
  -- Close out anything the screen got to first. Before the claim, so a
  -- notification read while this batch was being assembled is still caught.
  update notification_deliveries d
     set status = 'skipped', error_code = 'seen',
         error_detail = 'read on the screen before the push went'
    from notifications n
   where n.id = d.notification_id
     and d.channel = 'web_push'
     and d.status = 'queued'
     and (n.read_at is not null or n.acknowledged_at is not null
          or n.dismissed_at is not null);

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

revoke all on function public.claim_push_batch(integer) from public, authenticated, anon;
grant execute on function public.claim_push_batch(integer) to service_role;

-- --- 2. the sweeps step back to being a net --------------------------
create or replace view v_job_schedule
with (security_invoker = true)
as
select * from (values
  ('service_reminders',      30,   'Reminders and escalation for unanswered requests (15)'),
  ('push_queue',             60,   'Net under the push trigger: catches what a dropped broadcast lost (62)'),
  ('expired_approvals',      300,  'Close approvals nobody answered (47)'),
  ('integration_health',     300,  'Check each restaurant''s integrations (61)'),
  ('low_stock',              900,  'Low-stock alerts (50)'),
  ('subscription_lifecycle', 3600, 'Trial, past-due and suspension transitions (59)'),
  ('subscription_billing',   3600, 'Raise the next period''s invoice (58)'),
  ('stale_duty',             1800, 'Cap duty sessions nobody clocked out of (48)'),
  ('event_retention',        3600, 'Trim the realtime ledger (7)')
) as t(job_name, every_seconds, purpose);

grant select on v_job_schedule to authenticated;

-- --- 3. say so, rather than hope ------------------------------------
do $assert$
declare n int;
begin
  select count(*) into n from pg_trigger
   where tgrelid = 'public.notifications'::regclass
     and tgname = 'notifications_push_now'
     and not tgisinternal;
  if n <> 1 then
    raise exception '0096: the push trigger is not on notifications (found %)', n;
  end if;

  select every_seconds into n from v_job_schedule where job_name = 'push_queue';
  if n <> 60 then
    raise exception '0096: the push net is every % seconds, expected 60', n;
  end if;

  -- The worker's topic must stay the worker's. If a policy is ever
  -- written that lets a client read it, every staff phone could watch
  -- every other restaurant's notifications go by.
  if exists (
    select 1 from pg_policy p
      join pg_class c on c.oid = p.polrelid
      join pg_namespace ns on ns.oid = c.relnamespace
     where ns.nspname = 'realtime' and c.relname = 'messages'
       and pg_get_expr(p.polqual, p.polrelid) like '%worker:%'
  ) then
    raise exception '0096: a policy on realtime.messages names the worker topic';
  end if;
end
$assert$;
