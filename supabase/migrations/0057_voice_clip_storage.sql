-- =====================================================================
-- 0057 — Somewhere to put the recordings, and a way to ask for them
--
-- 0047 built the library: the table, the uniqueness rule, the check that
-- an event clip names a real event, and app.voice_announcement to
-- assemble "table four" + "food is ready" in the right order. What it did
-- not build was anywhere to store an mp3, or any way for a browser to
-- call the assembler — app.voice_announcement lives in the app schema,
-- which PostgREST does not expose, so the one function that matters was
-- unreachable from the screen that needs it.
--
-- The wrapper is thin on purpose. The logic stays in app, where the rest
-- of the schema's logic is; this only makes it callable.
-- =====================================================================

create or replace function voice_announcement(
  p_event_key   text,
  p_table_label text,
  p_language    text default null
)
returns table (seq smallint, kind text, audio_url text, transcript text)
language sql
stable
security definer
set search_path = public, app
as $$
  select * from app.voice_announcement(
    p_event_key,
    p_table_label,
    -- The staff member's own choice is the default, so a screen does not
    -- have to know its own language to ask a question about sound.
    coalesce(p_language, (select s.sound_language from staff s
                           where s.auth_user_id = auth.uid()), 'en')
  );
$$;

revoke execute on function voice_announcement(text, text, text) from public;
grant execute on function voice_announcement(text, text, text) to authenticated;

comment on function voice_announcement(text, text, text) is
  'Browser-reachable wrapper over app.voice_announcement. Returns the clips
   to play in order, or nothing at all when the set is incomplete — see
   0047 for why half an announcement is worse than none. Defaults to the
   caller''s own sound_language.';

-- ---------------------------------------------------------------------
-- The bucket.
--
-- Public read: a clip is a recording of "table four", which is neither
-- secret nor tenant data — the whole library is shared across every
-- restaurant, which is the point of it being a library. Writes are
-- platform-admin only, because a wrong file here plays out loud in
-- somebody's dining room.
-- ---------------------------------------------------------------------
do $storage$
begin
  if not exists (select 1 from information_schema.schemata where schema_name = 'storage') then
    raise notice 'no storage schema (PGlite); skipping the voice clip bucket';
    return;
  end if;

  insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
  values ('voice-clips', 'voice-clips', true, 2 * 1024 * 1024,
          array['audio/mpeg','audio/mp3','audio/wav','audio/ogg','audio/webm','audio/aac','audio/mp4'])
  on conflict (id) do update
    set public = excluded.public,
        file_size_limit = excluded.file_size_limit,
        allowed_mime_types = excluded.allowed_mime_types;

  drop policy if exists voice_clip_read on storage.objects;
  create policy voice_clip_read on storage.objects
    for select to public
    using (bucket_id = 'voice-clips');

  drop policy if exists voice_clip_admin_write on storage.objects;
  create policy voice_clip_admin_write on storage.objects
    for all to authenticated
    using (bucket_id = 'voice-clips' and app.is_platform_admin())
    with check (bucket_id = 'voice-clips' and app.is_platform_admin());
end
$storage$;

do $check$
begin
  if not has_function_privilege('authenticated', 'voice_announcement(text, text, text)', 'EXECUTE') then
    raise exception 'a staff screen still cannot ask what to play';
  end if;
  if has_function_privilege('anon', 'voice_announcement(text, text, text)', 'EXECUTE') then
    raise exception 'a guest can ask for staff announcements';
  end if;
  raise notice '0057: voice clips have a bucket, and the assembler is reachable';
end
$check$;
