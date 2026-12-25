-- =====================================================================
-- 0095 — Events arrive as a broadcast, not as a row somebody notices
--
-- 0087 made the realtime layer deliver at all. This one makes it quick.
--
-- WHAT WAS MEASURED, against this database, from one client:
--
--   plain HTTP round trip to the project      ~170 ms
--   postgres_changes on realtime_events        median 648 ms, worst 4478 ms
--   realtime.send on the same topic            median 156 ms, worst 488 ms
--
-- 156 ms is the round trip. The broadcast path adds nothing measurable;
-- postgres_changes adds about half a second, and under load the tail runs
-- to seconds. That half second is the write-ahead log being decoded, the
-- row being matched against every subscriber's filter, and the row-level
-- security policy being evaluated once per subscriber. None of that work
-- is needed here: the row has already been authorised by the policy that
-- let it be written, and every subscriber on a branch topic wants every
-- event on that branch.
--
-- So the row is still written — it is the ledger, the cursor and the
-- replay — and a trigger hands a copy straight to the broadcast system.
--
-- WHAT IS DELIBERATELY NOT CHANGED
--
-- realtime_events stays in the supabase_realtime publication. A browser
-- tab left open across this deploy is still running the old bundle and is
-- still listening on postgres_changes; taking the table out of the
-- publication would strike it silent until somebody reloads. It can be
-- removed once no old tab can still be open, and until then it costs a
-- little write-ahead log and nothing in the broadcast path.
-- =====================================================================

-- --- 1. hand each event to the broadcast system ----------------------
create or replace function app.broadcast_realtime_event()
returns trigger
language plpgsql
security definer
set search_path = public, app
as $$
begin
  -- The topic the client subscribes to is scope and id, the same pair the
  -- old postgres_changes filter used, so no screen has to learn a new name.
  begin
    perform realtime.send(
      to_jsonb(new),
      'event',
      new.scope || ':' || new.scope_id::text,
      true   -- private: who may listen is decided by the policies below
    );
  exception when others then
    -- A broadcast that cannot be sent must never roll back the order that
    -- caused it. The row is committed either way, and the client's
    -- catch-up reads it from the table on its next connect — slower, but
    -- never lost. This is the whole reason the table is still the
    -- authority rather than the message being the only copy.
    null;
  end;
  return null;  -- after-insert trigger: the return value is ignored
end
$$;

revoke all on function app.broadcast_realtime_event() from public;

drop trigger if exists realtime_events_broadcast on realtime_events;
create trigger realtime_events_broadcast
  after insert on realtime_events
  for each row execute function app.broadcast_realtime_event();

-- --- 1a. a stand-in, for a database that is not a Supabase project ---
--
-- The schema tests run on PGlite, which has no `realtime` schema: no
-- messages table, no topic(). Without one the policies below cannot be
-- created and the rule about who may listen goes untested, which is the
-- half of this migration most worth testing.
--
-- So where the schema is absent, enough of it is built to hold the
-- policies and to answer them. This is the same bargain 0087 struck when
-- it created the `supabase_realtime` publication on a database that had
-- none: make the test database agree with Supabase rather than skip the
-- check. It never runs on Supabase, where the real thing is already there,
-- and it deliberately builds no `send` — a stand-in that pretended to
-- broadcast would be a test that passes while nothing is delivered.
do $standin$
begin
  if not exists (select 1 from pg_namespace where nspname = 'realtime') then
    create schema realtime;

    -- The real one reads the topic of the subscription being authorised
    -- out of a per-request setting. So does this.
    execute $fn$
      create function realtime.topic() returns text
      language sql stable as $body$
        select current_setting('realtime.topic', true)
      $body$;
    $fn$;

    create table realtime.messages (
      id          bigserial primary key,
      topic       text not null,
      extension   text,
      payload     jsonb,
      inserted_at timestamptz not null default now()
    );
    alter table realtime.messages enable row level security;
    grant select, insert, update on realtime.messages to anon, authenticated;
    grant usage on schema realtime to anon, authenticated;
    grant usage, select on sequence realtime.messages_id_seq to anon, authenticated;
  end if;
end
$standin$;

-- --- 2. who may listen on a private topic ----------------------------
--
-- realtime.messages has row-level security on and, until now, no policy at
-- all: every private topic was readable by nobody but the service role.
-- That is why this had to come with the trigger rather than after it.
--
-- SELECT only. anon and authenticated hold INSERT and UPDATE on this table
-- as well, by Supabase's own grants, and no policy here lets them use it —
-- a client may receive a broadcast and may never send one. A waiter's
-- phone must not be able to tell a kitchen that a dish is ready.

drop policy if exists tabletap_staff_read_branch on realtime.messages;
create policy tabletap_staff_read_branch on realtime.messages
  for select
  to authenticated
  using (
    -- Guard the cast first. A topic that is not ours, or not a uuid after
    -- the colon, must fail the test rather than raise: an exception here
    -- is an error on somebody else's subscription.
    realtime.topic() ~ '^branch:[0-9a-fA-F-]{36}$'
    and (
      app.is_platform_admin()
      or app.staff_in_branch((split_part(realtime.topic(), ':', 2))::uuid)
    )
  );

drop policy if exists tabletap_guest_read_session on realtime.messages;
create policy tabletap_guest_read_session on realtime.messages
  for select
  to anon
  using (
    realtime.topic() ~ '^session:[0-9a-fA-F-]{36}$'
    and coalesce(
      app.is_customer_of_session((split_part(realtime.topic(), ':', 2))::uuid),
      false)
  );

-- A guest whose token was minted as `authenticated` rather than `anon`
-- would otherwise fall through both policies. The staff policy above is
-- the only one `authenticated` has, and a guest is in no branch.
drop policy if exists tabletap_guest_read_session_auth on realtime.messages;
create policy tabletap_guest_read_session_auth on realtime.messages
  for select
  to authenticated
  using (
    realtime.topic() ~ '^session:[0-9a-fA-F-]{36}$'
    and coalesce(
      app.is_customer_of_session((split_part(realtime.topic(), ':', 2))::uuid),
      false)
  );

-- --- 3. a locked phone is not waiting twenty seconds -----------------
--
-- A backgrounded or locked device cannot hold a socket open, whatever the
-- client does: the browser throttles the heartbeat and the server closes
-- it. Web push is the only thing that reaches it, and the job that queues
-- the push ran every twenty seconds. The sweep is one query over fresh
-- notifications, so running it every five costs four times very little.
--
-- The schedule is a view of literals rather than a table, so it is
-- rewritten whole. Every other line is copied unchanged from 0077.
create or replace view v_job_schedule
with (security_invoker = true)
as
select * from (values
  ('service_reminders',      30,   'Reminders and escalation for unanswered requests (15)'),
  ('push_queue',             5,    'Queue web push for fresh notifications (62)'),
  ('expired_approvals',      300,  'Close approvals nobody answered (47)'),
  ('integration_health',     300,  'Check each restaurant''s integrations (61)'),
  ('low_stock',              900,  'Low-stock alerts (50)'),
  ('subscription_lifecycle', 3600, 'Trial, past-due and suspension transitions (59)'),
  ('subscription_billing',   3600, 'Raise the next period''s invoice (58)'),
  ('stale_duty',             1800, 'Cap duty sessions nobody clocked out of (48)'),
  ('event_retention',        3600, 'Trim the realtime ledger (7)')
) as t(job_name, every_seconds, purpose);

grant select on v_job_schedule to authenticated;

-- --- 4. say so, rather than hope ------------------------------------
do $assert$
declare n int;
begin
  select count(*) into n from pg_trigger
   where tgrelid = 'public.realtime_events'::regclass
     and tgname = 'realtime_events_broadcast'
     and not tgisinternal;
  if n <> 1 then
    raise exception '0095: the broadcast trigger is not on realtime_events (found %)', n;
  end if;

  -- Three read policies and no write policy. If a later migration adds an
  -- INSERT or UPDATE policy here, a client gains the ability to forge an
  -- event, and this is the line that should stop it.
  select count(*) into n from pg_policy p
    join pg_class c on c.oid = p.polrelid
    join pg_namespace ns on ns.oid = c.relnamespace
   where ns.nspname = 'realtime' and c.relname = 'messages'
     and p.polname like 'tabletap_%';
  if n <> 3 then
    raise exception '0095: expected three tabletap policies on realtime.messages, found %', n;
  end if;

  select count(*) into n from pg_policy p
    join pg_class c on c.oid = p.polrelid
    join pg_namespace ns on ns.oid = c.relnamespace
   where ns.nspname = 'realtime' and c.relname = 'messages'
     and p.polname like 'tabletap_%' and p.polcmd <> 'r';
  if n <> 0 then
    raise exception '0095: a tabletap policy on realtime.messages is not read-only';
  end if;

  select every_seconds into n from v_job_schedule where job_name = 'push_queue';
  if n <> 5 then
    raise exception '0095: push_queue is still every % seconds', n;
  end if;

  -- The table must still be the authority. If it ever stops being written,
  -- catch-up has nothing to replay and a dropped broadcast is a lost event.
  if not exists (
    select 1 from pg_publication_tables
     where pubname = 'supabase_realtime' and schemaname = 'public'
       and tablename = 'realtime_events') then
    raise exception '0095: realtime_events left the publication; old tabs would go silent';
  end if;
end
$assert$;
