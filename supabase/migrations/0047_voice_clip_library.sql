-- =====================================================================
-- 0047 — Recorded voice clips, assembled rather than recorded per case
--
-- 0009 already gives every restaurant a voice_notification_configs row per
-- event per role, with three delivery modes: synthesised speech, an uploaded
-- file, or a chime. This adds the library the 'audio_file' mode was always
-- going to need, and the one thing that makes it practical.
--
-- The problem with uploaded audio is combinatorial. "Table 4, food ready" is
-- one recording; so is "Table 5, food ready"; so is "Table 4, bill
-- requested". Twenty events across forty tables in three languages is 2,400
-- recordings, which nobody is going to make. So clips are recorded once per
-- part and played in sequence: the table number is one clip, the event is
-- another, and the announcement is the two back to back.
--
-- That turns 2,400 recordings into 20 events + 40 tables + a handful of
-- connectors, per language — about 190 instead, and the table clips are
-- reused by every restaurant on the platform.
--
-- Order is table first, then event: "Table 4 — food is ready". A waiter
-- hears which table it is while still deciding whether to listen, which is
-- the opposite way round from "food is ready, table 4", where the useful
-- half arrives after they have stopped paying attention.
--
-- Like dish_images this is platform-owned, not tenant data. A restaurant
-- does not record "Table 4" for itself.
-- =====================================================================

create table voice_clips (
  id          uuid primary key default gen_random_uuid(),

  -- 'event'  : clip_key is a notification_events key, e.g. 'item.ready'
  -- 'table'  : clip_key is a table label as printed on the QR, e.g. '4'
  -- 'prefix' : played before everything, e.g. a chime or "attention"
  -- 'suffix' : played after, e.g. "please"
  kind        text not null check (kind in ('event','table','prefix','suffix')),

  -- Three to start, because three sets of recordings is what one person can
  -- actually produce. The column takes the same nine the rest of the schema
  -- allows, so adding Tamil later is data, not a migration.
  language    text not null default 'en'
                check (language in ('en','hi','te','ta','kn','ml','mr','bn','gu')),

  clip_key    text not null,
  audio_url   text not null,
  duration_ms integer check (duration_ms is null or duration_ms between 1 and 30000),

  -- What the clip says, for the admin screen. Nobody can tell twenty Telugu
  -- clips apart from their file names alone.
  transcript  text,

  is_active   boolean not null default true,
  uploaded_by uuid references platform_admins(id) on delete set null,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),

  unique (kind, language, clip_key),

  -- An event clip must name an event that exists; a stray key would be a
  -- clip that can never play, discovered only by its silence.
  constraint voice_clips_event_key_known check (
    kind <> 'event' or clip_key in (
      'order.placed','order.additional','order.modified','order.cancelled',
      'order.delayed','item.ready','service.requested','service.unattended',
      'bill.requested','payment.verify_upi','payment.cash_requested',
      'payment.verified','payment.disputed','table.cleaning','table.transferred',
      'complaint.raised','approval.requested','duty.handover_required',
      'stock.low','reservation.due')
  )
);

select app.attach_updated_at('voice_clips');

create index voice_clips_lookup on voice_clips (language, kind, clip_key) where is_active;

comment on table voice_clips is
  'Platform-wide recorded clips, played in sequence to build an announcement.';

-- --- assembling the announcement --------------------------------------
--
-- Returns the clips to play, in order, or an empty array when the set is
-- incomplete. Incomplete deliberately means nothing rather than something:
-- a missing table clip would otherwise announce "food is ready" with no
-- table, which is worse than a chime, because the waiter walks to the pass
-- to find out and the screen was there all along.
create or replace function app.voice_announcement(
  p_event_key   text,
  p_table_label text,
  p_language    text default 'en'
)
returns table (seq smallint, kind text, audio_url text, transcript text)
language sql
stable
security definer
set search_path = public, app
as $$
  with wanted as (
    select 1::smallint as seq, 'prefix'::text as kind, null::text        as key
    union all select 2, 'table', p_table_label
    union all select 3, 'event', p_event_key
    union all select 4, 'suffix', null
  ),
  found as (
    select w.seq, w.kind, c.audio_url, c.transcript,
           -- prefix and suffix are optional furniture; table and event are
           -- the announcement itself.
           (w.kind in ('table','event')) as required
      from wanted w
      left join voice_clips c
        on c.kind = w.kind
       and c.language = p_language
       and c.is_active
       and (w.key is null or c.clip_key = w.key)
       and (w.key is not null or c.clip_key = 'default')
  )
  select f.seq, f.kind, f.audio_url, f.transcript
    from found f
   where f.audio_url is not null
     and not exists (select 1 from found g where g.required and g.audio_url is null)
   order by f.seq;
$$;

comment on function app.voice_announcement(text, text, text) is
  'Ordered clips for one announcement: table number then event. Empty when a
   required clip is missing, so the caller falls back to speech or a chime
   rather than playing half a sentence.';

-- --- privileges --------------------------------------------------------
-- Created after 0043 and 0045, so nothing is granted by default.
grant select on voice_clips to anon, authenticated;

alter table voice_clips enable row level security;

create policy voice_clips_read on voice_clips
  for select to public
  using (is_active or app.is_platform_admin());

create policy voice_clips_admin_write on voice_clips
  for all to public
  using (app.is_platform_admin())
  with check (app.is_platform_admin());

revoke all on function app.voice_announcement(text, text, text) from public;
grant execute on function app.voice_announcement(text, text, text) to authenticated;

-- --- the staff member's own switch -------------------------------------
--
-- Browsers refuse to play audio until the page has been interacted with, so
-- there has to be a control anyway; this makes it a setting rather than a
-- per-page accident, and remembers it per person rather than per device.
alter table staff
  add column sound_enabled boolean not null default true,
  add column sound_language text not null default 'en'
    check (sound_language in ('en','hi','te','ta','kn','ml','mr','bn','gu'));

comment on column staff.sound_enabled is
  'Whether this person hears spoken alerts. The browser still needs one tap
   per session before any audio can play at all.';

-- --- and the grant those two columns would otherwise never get ---------
--
-- 0031 took UPDATE on `staff` away from everyone and granted it back column
-- by column, naming every column that existed at the time. That list was a
-- snapshot: a column added afterwards is in no grant, so `authenticated`
-- cannot write it, and the failure is a silent no-op rather than an error —
-- the toggle would move on screen and never persist.
--
-- Re-deriving the list is the fix, not adding two names to it, because the
-- next migration to add a column would hit this again. The excluded four
-- stay excluded: they are the approval ceilings, and set_staff_limits is
-- the only way they change.
do $$
declare v_cols text;
begin
  select string_agg(quote_ident(column_name), ', ' order by ordinal_position) into v_cols
  from information_schema.columns
  where table_schema = 'public' and table_name = 'staff'
    and column_name not in ('max_discount_bp', 'max_discount_paise',
                            'max_complimentary_paise', 'max_refund_paise');

  execute 'revoke update on staff from anon, authenticated';
  execute format('grant update (%s) on staff to authenticated', v_cols);
end;
$$;

-- staff_self_update already lets a person write their own row, but it pins
-- every column that would be an escalation. These two are neither.
do $assert$
begin
  if not has_table_privilege('anon', 'voice_clips', 'SELECT') then
    raise exception 'clips unreadable';
  end if;
  if has_table_privilege('anon', 'voice_clips', 'INSERT') then
    raise exception 'anon can write the clip library';
  end if;

  -- The toggle must actually be writable, and the ceilings must not be.
  if not has_column_privilege('authenticated', 'staff', 'sound_enabled', 'UPDATE') then
    raise exception 'staff cannot change their own sound setting';
  end if;
  if not has_column_privilege('authenticated', 'staff', 'sound_language', 'UPDATE') then
    raise exception 'staff cannot change their own alert language';
  end if;
  if has_column_privilege('authenticated', 'staff', 'max_discount_bp', 'UPDATE') then
    raise exception 'the discount ceiling became directly writable';
  end if;
end
$assert$;
