-- =====================================================================
-- 0051 — Handing the staff Android app out
--
-- The app itself does not exist yet, and this migration does not pretend
-- otherwise. What it builds is the way it will be distributed, so the
-- button can sit in everyone's account page today and start working the
-- day a file is uploaded, rather than needing a release of this web app to
-- turn it on.
--
-- WHY AN APP AT ALL, WHEN THE WEB APP ALREADY WORKS
--
-- Guests never need one and will never be offered one: they scan a QR code
-- and order in the browser, which is the whole point of the product.
--
-- Staff are the opposite case. A browser only delivers a notification
-- while it is open; a waiter whose phone is in their pocket with the screen
-- off gets nothing, and "the order is ready" an hour late is worse than
-- useless. That is a limitation of the web platform, not of this code, and
-- the only way past it is an installed app. So the app is for staff and
-- owners, and it will talk to this same database with the same realtime
-- updates.
--
-- WHY NOT THE PLAY STORE
--
-- Nothing here prevents a Play Store listing later. But a restaurant
-- product ships to a known, small set of phones, and review delays should
-- not sit between a fix and a kitchen. Serving a signed APK the platform
-- controls is the arrangement that matches how this will actually be
-- operated — and it is why version_code exists: the app compares it to
-- its own to know an update is waiting.
-- =====================================================================

create table app_releases (
  id                uuid primary key default gen_random_uuid(),

  platform          text not null default 'android'
                      check (platform in ('android','ios')),

  -- What a person sees, and what the app compares. Two fields because
  -- "2.1.0" sorts wrongly as text and a monotonic integer does not.
  version_name      text not null,
  version_code      integer not null check (version_code > 0),

  file_url          text not null,
  file_size_bytes   bigint check (file_size_bytes is null or file_size_bytes > 0),
  -- Lets a careful installer check the download. Android itself verifies
  -- the signature; this is for a human comparing what they were sent.
  sha256            text,

  release_notes     text,
  min_android_api   integer,

  -- Nothing is handed out until someone decides it should be. An upload
  -- that turns out to be the wrong build is unpublished, not deleted, so
  -- the record of what was once offered survives.
  is_published      boolean not null default false,
  published_at      timestamptz,

  uploaded_by       uuid references platform_admins(id) on delete set null,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),

  unique (platform, version_code)
);

create index app_releases_live_idx
  on app_releases (platform, version_code desc)
  where is_published;

create trigger app_releases_touch
  before update on app_releases
  for each row execute function app.touch_updated_at();

-- --- who may see and change it ---------------------------------------
alter table app_releases enable row level security;

-- Every signed-in person, whatever their role: a waiter needs the app as
-- much as an owner does, so this is deliberately not behind a permission.
-- Only published rows, and only through the view below.
create policy app_releases_staff_read on app_releases
  for select to public
  using (is_published and auth.uid() is not null);

create policy app_releases_admin_all on app_releases
  for all to public
  using (app.is_platform_admin()) with check (app.is_platform_admin());

grant select on app_releases to authenticated;
revoke all on app_releases from anon;

-- --- what the account page reads --------------------------------------
create view v_current_app_release with (security_invoker = true) as
select distinct on (platform)
  platform, version_name, version_code, file_url, file_size_bytes,
  sha256, release_notes, min_android_api, published_at
from app_releases
where is_published
order by platform, version_code desc;

grant select on v_current_app_release to authenticated;

-- --- where the file lives ---------------------------------------------
-- Guarded: storage is a Supabase schema and the test harness is Postgres
-- in WebAssembly, which has none. See 0050 for the same reasoning.
do $storage$
begin
  if not exists (select 1 from information_schema.schemata where schema_name = 'storage') then
    raise notice 'no storage schema (PGlite) — app-releases bucket skipped';
    return;
  end if;

  insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
  values ('app-releases', 'app-releases', true, 209715200,
          array['application/vnd.android.package-archive','application/octet-stream'])
  on conflict (id) do update
    set public = excluded.public,
        file_size_limit = excluded.file_size_limit,
        allowed_mime_types = excluded.allowed_mime_types;

  execute $p$
    drop policy if exists app_release_read on storage.objects;
    create policy app_release_read on storage.objects
      for select to public
      using (bucket_id = 'app-releases');
  $p$;

  -- Only the platform publishes builds. A restaurant uploading its own
  -- APK to a bucket every other restaurant installs from is the one thing
  -- this must not allow.
  execute $p$
    drop policy if exists app_release_admin_write on storage.objects;
    create policy app_release_admin_write on storage.objects
      for all to authenticated
      using (bucket_id = 'app-releases' and app.is_platform_admin())
      with check (bucket_id = 'app-releases' and app.is_platform_admin());
  $p$;

  raise notice 'app-releases bucket and policies ready';
end
$storage$;

-- --- proof ------------------------------------------------------------
do $check$
declare
  v_anon boolean;
  v_staff boolean;
begin
  select has_table_privilege('anon', 'app_releases', 'SELECT') into v_anon;
  select has_table_privilege('authenticated', 'v_current_app_release', 'SELECT') into v_staff;

  if v_anon then
    raise exception 'a guest can see the staff app release';
  end if;
  if not v_staff then
    raise exception 'staff cannot read the current release';
  end if;

  raise notice 'app_releases: staff read published only, platform writes';
end
$check$;
