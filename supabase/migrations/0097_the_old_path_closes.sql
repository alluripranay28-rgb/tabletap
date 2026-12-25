-- =====================================================================
-- 0097 — The write-ahead log stops being read for every listener
--
-- 0095 moved events onto realtime.send and left the old path standing,
-- because a staff tab still running the previous bundle was listening on
-- it and taking it away would have struck that tab dumb. The tabs have
-- been reloaded, so it closes here.
--
-- WHAT WAS COSTING WHAT
--
-- With realtime_events in supabase_realtime, Realtime decoded the
-- write-ahead log for that table and re-evaluated its RLS once per
-- subscriber, on every row — work the database had already done when the
-- row was written. Measured on this project: a median of 648 ms and a
-- worst case of 4478 ms, against 192 ms through the broadcast trigger.
-- With no subscriber left on it, that decoding is pure cost: the free
-- plan pays for it in resources nobody is reading.
--
-- WHAT IS NOT TOUCHED
--
-- supabase_realtime_messages_publication, which carries
-- realtime.messages. That is the broadcast path itself — the one
-- everything now arrives on. Dropping a table from the wrong publication
-- here would silence the whole product, so the assertion below names
-- both and checks them separately.
--
-- The realtime_events TABLE is untouched and keeps doing its two jobs:
-- it is the cursor a reconnecting screen catches up from, and it is the
-- ledger module 7 asks for. Only the streaming of it is withdrawn.
--
-- REVERSING THIS
--
--   alter publication supabase_realtime add table realtime_events;
--
-- which is worth knowing because a tab from before 0095 has no other way
-- to hear anything. If one is found still running, reload it rather than
-- putting the table back.
-- =====================================================================

do $$
begin
  if not exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    raise notice '0097: no supabase_realtime publication here — nothing to withdraw';
    return;
  end if;

  if exists (
    select 1 from pg_publication p
      join pg_publication_rel pr on pr.prpubid = p.oid
      join pg_class c on c.oid = pr.prrelid
      join pg_namespace n on n.oid = c.relnamespace
     where p.pubname = 'supabase_realtime'
       and n.nspname = 'public' and c.relname = 'realtime_events'
  ) then
    alter publication supabase_realtime drop table public.realtime_events;
  end if;
end
$$;

do $assert$
declare n int;
begin
  -- Gone from the old path.
  select count(*) into n
    from pg_publication p
    join pg_publication_rel pr on pr.prpubid = p.oid
    join pg_class c on c.oid = pr.prrelid
   where p.pubname = 'supabase_realtime' and c.relname = 'realtime_events';
  if n <> 0 then
    raise exception '0097: realtime_events is still being streamed (% rows)', n;
  end if;

  -- Still there on the new one, where everything now arrives. Checked
  -- only where that publication exists at all, so the stand-in schema a
  -- test database builds does not fail this.
  if exists (select 1 from pg_publication
              where pubname = 'supabase_realtime_messages_publication') then
    select count(*) into n
      from pg_publication p
      join pg_publication_rel pr on pr.prpubid = p.oid
      join pg_class c on c.oid = pr.prrelid
      join pg_namespace ns on ns.oid = c.relnamespace
     where p.pubname = 'supabase_realtime_messages_publication'
       and ns.nspname = 'realtime' and c.relname = 'messages';
    if n <> 1 then
      raise exception '0097: realtime.messages is not being streamed — the broadcast path is cut';
    end if;
  end if;

  -- And the table itself is untouched: it is still the replay cursor.
  if to_regclass('public.realtime_events') is null then
    raise exception '0097: realtime_events is gone — only its streaming should be';
  end if;
end
$assert$;
