-- =====================================================================
-- 0087 — Make the realtime layer actually broadcast
--
-- Module 7 was built end to end and has never delivered a single event.
--
-- 0018 created realtime_events. Triggers and RPCs across the schema insert
-- into it. apps/web/src/lib/realtime.ts subscribes to it, de-duplicates by
-- event_uid, keeps a cursor and replays the tail on reconnect. Every piece
-- is there and correct.
--
-- What nobody ever wrote is the one line that makes Postgres hand those
-- inserts to Supabase Realtime: the table was never added to the
-- `supabase_realtime` publication. The publication exists and is empty. A
-- client subscribing to postgres_changes on a table outside the publication
-- gets a successful subscription, the SUBSCRIBED status the UI shows as
-- "live", and silence. So every screen in this product — the guest's order
-- tracker, the kitchen display, the waiter's worklist, the cashier's queue,
-- the manager's floor — has been refresh-only since it was written, and
-- said "live" while being nothing of the sort.
--
-- The second half of the bug is that publishing alone would have fixed the
-- staff screens and left the guest exactly as silent. Realtime applies RLS
-- per subscriber, and realtime_events has four policies: one for platform
-- admins and three for staff, all resting on app.tenant_scope. A dining
-- guest is `anon` with a dining_session_id claim and no staff row, so
-- tenant_scope is false for them and always was. The guest could hold the
-- SELECT grant, subscribe successfully, and still never be shown a row.
--
-- Both halves are fixed here, because either one alone leaves the feature
-- broken for the people it was built for.
-- =====================================================================

-- --- 1. publish the table -------------------------------------------
--
-- Guarded: `alter publication ... add table` errors if the table is
-- already a member, and this migration must be safe to re-run.
do $publish$
begin
  -- Supabase creates this publication with every project, empty. A
  -- database that is not a Supabase project — the PGlite instance the
  -- schema tests run on, or a self-hosted deployment — has no such
  -- publication, and the add below would fail on it. Creating it empty is
  -- exactly what Supabase itself does, so this makes the two agree rather
  -- than special-casing the test.
  if not exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    create publication supabase_realtime;
  end if;

  if not exists (
    select 1 from pg_publication_tables
     where pubname = 'supabase_realtime'
       and schemaname = 'public'
       and tablename = 'realtime_events'
  ) then
    alter publication supabase_realtime add table realtime_events;
  end if;
end
$publish$;

-- Only INSERTs are listened for, and an INSERT carries the whole new row
-- whatever the replica identity is, so the default (primary key) is left
-- alone. `replica identity full` would double the WAL this table writes to
-- no purpose.

-- --- 2. let a guest read their own session's events ------------------
--
-- Narrow on purpose: scope 'session', and only the session the caller's own
-- token names. Not branch events, which carry other tables' traffic, and
-- not another session at a merged table — the client only ever subscribes
-- to its own session id, so a wider policy would grant what nothing asks
-- for.
--
-- coalesce because app.is_customer_of_session returns NULL, not false, for
-- a caller holding no session claim: `null = null` is null, and `true and
-- null` is null. Under RLS null denies, so this was already fail-closed —
-- the coalesce says so out loud rather than leaving the next reader to
-- work out whether this line is a hole.
drop policy if exists realtime_events_guest_select on realtime_events;
create policy realtime_events_guest_select on realtime_events
  for select
  to anon
  using (
    scope = 'session'
    and scope_id is not null
    and coalesce(app.is_customer_of_session(scope_id), false)
  );

do $assert$
declare
  n int;
begin
  -- The publication must now carry it, or nothing above mattered.
  select count(*) into n
    from pg_publication_tables
   where pubname = 'supabase_realtime'
     and schemaname = 'public'
     and tablename = 'realtime_events';
  if n <> 1 then
    raise exception '0087: realtime_events is still not published (found %)', n;
  end if;

  -- And the guest policy must exist, be a SELECT policy, and be restricted
  -- to anon rather than applying to every role.
  select count(*) into n
    from pg_policy p
    join pg_class c on c.oid = p.polrelid
   where c.relname = 'realtime_events'
     and p.polname = 'realtime_events_guest_select'
     and p.polcmd = 'r'
     and 'anon'::regrole = any(p.polroles);
  if n <> 1 then
    raise exception '0087: the guest select policy is missing or not scoped to anon';
  end if;

  -- The policy must not be a blanket true. If this expression ever loses
  -- its session test, every guest sees every other table's events.
  if (select pg_get_expr(polqual, polrelid)
        from pg_policy where polname = 'realtime_events_guest_select')
     not like '%is_customer_of_session%' then
    raise exception '0087: the guest policy no longer checks the session';
  end if;
end
$assert$;
