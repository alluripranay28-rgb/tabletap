-- 0090 — the public website, and the Super Admin screens that write it
--
-- Three ideas hold this up.
--
-- 1. The editing tables ARE the draft. There is no second copy of every
--    row with a 'draft' flag on it, because two rows per thing is how a
--    CMS ends up showing one of them by accident.
--
-- 2. Publishing takes a snapshot of the whole site into
--    website_publications and marks it current. The public pages read
--    that one row and nothing else. So a draft cannot leak: the signed-out
--    reader has no grant on any editing table, not merely no policy.
--    Rolling back is republishing an older snapshot — the same operation,
--    so it is as well tested as publishing itself.
--
-- 3. Prices are NOT stored here. `plans` already holds them, with a
--    `visibility` column that says which are public. A second price in a
--    second table is a wrong price waiting to be quoted at somebody.
--
-- Everything written here is platform content. None of it is tenant data,
-- so no table carries restaurant_id and none is reachable by a
-- restaurant's staff.

-- ---------------------------------------------------------------------
-- Guards that run on every text field a visitor will see.
-- ---------------------------------------------------------------------
-- Marketing copy is markdown and plain text. It is never injected as
-- HTML by the app, so this is defence in depth rather than the defence
-- itself — but a <script> reaching the column at all means something
-- upstream is wrong, and the right time to find that out is the insert.
create or replace function app.website_text_is_safe(p text)
returns boolean
language sql
immutable
as $$
  select p is null
     or (p !~* '<\s*script' and p !~* 'javascript\s*:' and p !~* '\son[a-z]+\s*=');
$$;

revoke execute on function app.website_text_is_safe(text) from public;
grant execute on function app.website_text_is_safe(text) to authenticated;

comment on function app.website_text_is_safe(text) is
  'False when a string carries a script tag, a javascript: URL or an inline event handler. Used by check constraints on website content so such a string cannot be stored, whatever the editor does.';

-- ---------------------------------------------------------------------
-- website_documents — the one-of-a-kind sections
-- ---------------------------------------------------------------------
-- General settings, the homepage, branding, header, footer, contact
-- details, social links, SEO, animations, the domain and the site's own
-- switches. Each is one row whose shape lives in the app, because these
-- sections gain and lose fields constantly and a migration per field is a
-- migration nobody writes.
create table if not exists website_documents (
  key           text primary key,
  label         text not null,
  content       jsonb not null default '{}'::jsonb,
  updated_at    timestamptz not null default now(),
  updated_by    uuid references platform_admins(id) on delete set null,
  constraint website_documents_content_is_object
    check (jsonb_typeof(content) = 'object')
);

comment on table website_documents is
  'The working copy of each one-of-a-kind website section. Never read by the public site: publishing copies it into website_publications.';
comment on column website_documents.content is
  'The section''s fields. Shape belongs to the app, not to this migration.';

-- ---------------------------------------------------------------------
-- The collections
-- ---------------------------------------------------------------------
create table if not exists website_media (
  id          uuid primary key default gen_random_uuid(),
  url         text not null,
  storage_path text,
  alt_text    text not null default '',
  title       text,
  mime_type   text,
  bytes       bigint,
  width       integer,
  height      integer,
  is_active   boolean not null default true,
  uploaded_by uuid references platform_admins(id) on delete set null,
  created_at  timestamptz not null default now(),
  constraint website_media_alt_is_safe check (app.website_text_is_safe(alt_text)),
  constraint website_media_title_is_safe check (app.website_text_is_safe(title)),
  constraint website_media_bytes_sane check (bytes is null or bytes >= 0)
);

comment on column website_media.alt_text is
  'What the picture shows, for a reader who cannot see it. Empty is allowed only for a picture that carries no meaning.';

create table if not exists website_features (
  id          uuid primary key default gen_random_uuid(),
  icon        text,
  title       text not null,
  body        text not null default '',
  category    text,
  sort_order  integer not null default 0,
  is_live     boolean not null default false,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  constraint website_features_title_is_safe check (app.website_text_is_safe(title)),
  constraint website_features_body_is_safe check (app.website_text_is_safe(body))
);

create table if not exists website_solutions (
  id          uuid primary key default gen_random_uuid(),
  slug        text not null unique,
  title       text not null,
  summary     text not null default '',
  body        text not null default '',
  audience    text,
  media_id    uuid references website_media(id) on delete set null,
  sort_order  integer not null default 0,
  is_live     boolean not null default false,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  constraint website_solutions_title_is_safe check (app.website_text_is_safe(title)),
  constraint website_solutions_summary_is_safe check (app.website_text_is_safe(summary)),
  constraint website_solutions_body_is_safe check (app.website_text_is_safe(body)),
  constraint website_solutions_slug_shape check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$')
);

-- A testimonial is somebody's own words about their own business. The
-- consent columns are not decoration: a quote with no named source and no
-- record of permission is not publishable, and the admin screen refuses
-- to go live without them. Nothing is seeded here, and nothing ever
-- should be — a quote this project wrote would be a review of TableTap
-- by TableTap.
create table if not exists website_testimonials (
  id            uuid primary key default gen_random_uuid(),
  quote         text not null,
  author_name   text not null,
  author_role   text,
  business_name text,
  media_id      uuid references website_media(id) on delete set null,
  consent_note  text not null,
  consent_on    date not null,
  sort_order    integer not null default 0,
  is_live       boolean not null default false,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  constraint website_testimonials_quote_is_safe check (app.website_text_is_safe(quote)),
  constraint website_testimonials_author_is_safe check (app.website_text_is_safe(author_name)),
  constraint website_testimonials_consent_recorded
    check (length(btrim(consent_note)) > 0 and length(btrim(author_name)) > 0)
);

comment on table website_testimonials is
  'Real quotes from real customers, each with a record of who gave permission and when. Never seeded, never generated.';
comment on column website_testimonials.consent_note is
  'How permission to publish this quote was given — who said it, where, and when. Required: a quote that cannot name its permission cannot go live.';

create table if not exists website_faqs (
  id          uuid primary key default gen_random_uuid(),
  question    text not null,
  answer      text not null,
  category    text,
  sort_order  integer not null default 0,
  is_live     boolean not null default false,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  constraint website_faqs_question_is_safe check (app.website_text_is_safe(question)),
  constraint website_faqs_answer_is_safe check (app.website_text_is_safe(answer))
);

create table if not exists website_legal_pages (
  id             uuid primary key default gen_random_uuid(),
  slug           text not null unique,
  title          text not null,
  body           text not null default '',
  effective_from date,
  is_live        boolean not null default false,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  constraint website_legal_title_is_safe check (app.website_text_is_safe(title)),
  constraint website_legal_body_is_safe check (app.website_text_is_safe(body)),
  constraint website_legal_slug_shape check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$')
);

create table if not exists website_showcase (
  id          uuid primary key default gen_random_uuid(),
  title       text not null,
  caption     text not null default '',
  media_id    uuid references website_media(id) on delete set null,
  kind        text not null default 'screenshot',
  sort_order  integer not null default 0,
  is_live     boolean not null default false,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  constraint website_showcase_kind check (kind in ('screenshot', 'photo', 'video')),
  constraint website_showcase_title_is_safe check (app.website_text_is_safe(title)),
  constraint website_showcase_caption_is_safe check (app.website_text_is_safe(caption))
);

-- ---------------------------------------------------------------------
-- website_publications — what the public actually reads
-- ---------------------------------------------------------------------
create table if not exists website_publications (
  id           bigserial primary key,
  version_no   integer not null unique,
  snapshot     jsonb not null,
  note         text,
  is_current   boolean not null default false,
  rolled_back_from integer,
  published_by uuid references platform_admins(id) on delete set null,
  published_at timestamptz not null default now(),
  constraint website_publications_snapshot_is_object
    check (jsonb_typeof(snapshot) = 'object')
);

comment on table website_publications is
  'One row per publish: the whole site''s content as the visitor sees it. The public pages read the row where is_current, and nothing else, so an unpublished draft cannot reach a visitor.';
comment on column website_publications.rolled_back_from is
  'Set when this publication was made by rolling back: the version_no whose content was republished. A rollback is a new publication, never a deletion, so the history stays a record of what was live and when.';

-- Exactly one current publication, enforced rather than remembered.
create unique index if not exists website_publications_one_current
  on website_publications ((true)) where is_current;

create index if not exists website_publications_recent
  on website_publications (published_at desc);

-- ---------------------------------------------------------------------
-- Publishing
-- ---------------------------------------------------------------------
-- The snapshot is built here, in one place, rather than assembled by the
-- caller. A snapshot the client composes is a snapshot the client can
-- compose wrongly — or deliberately.
create or replace function app.website_snapshot()
returns jsonb
language sql
stable
security definer
set search_path = public, app
as $$
  select jsonb_build_object(
    'documents', coalesce(
      (select jsonb_object_agg(key, content) from website_documents), '{}'::jsonb),
    'features', coalesce((
      select jsonb_agg(to_jsonb(f) - 'is_live' order by f.sort_order, f.created_at)
      from website_features f where f.is_live), '[]'::jsonb),
    'solutions', coalesce((
      select jsonb_agg(to_jsonb(s) - 'is_live' order by s.sort_order, s.created_at)
      from website_solutions s where s.is_live), '[]'::jsonb),
    'testimonials', coalesce((
      -- The consent record stays out of the published snapshot: it is our
      -- evidence, not the visitor's business, and it may name a person.
      select jsonb_agg((to_jsonb(t) - 'is_live' - 'consent_note' - 'consent_on')
                       order by t.sort_order, t.created_at)
      from website_testimonials t where t.is_live), '[]'::jsonb),
    'faqs', coalesce((
      select jsonb_agg(to_jsonb(q) - 'is_live' order by q.sort_order, q.created_at)
      from website_faqs q where q.is_live), '[]'::jsonb),
    'legal_pages', coalesce((
      select jsonb_agg(to_jsonb(l) - 'is_live' order by l.title)
      from website_legal_pages l where l.is_live), '[]'::jsonb),
    'showcase', coalesce((
      select jsonb_agg(to_jsonb(w) - 'is_live' order by w.sort_order, w.created_at)
      from website_showcase w where w.is_live), '[]'::jsonb),
    -- Prices come from the plans the platform actually sells. Copying
    -- them into the snapshot freezes what the page quoted on the day it
    -- was published, which is the honest thing for a price to do.
    'plans', coalesce((
      select jsonb_agg(jsonb_build_object(
               'code', p.code, 'name', p.name, 'description', p.description,
               'price_monthly_paise', p.price_monthly_paise,
               'price_annual_paise', p.price_annual_paise,
               'gst_rate_bp', p.gst_rate_bp,
               'tagline', p.tagline,
               'trial_days', p.trial_days,
               'features', coalesce((
                 select jsonb_agg(ff.label order by ff.sort_order)
                 from plan_features pf join feature_flags ff on ff.key = pf.feature_key
                 where pf.plan_id = p.id), '[]'::jsonb))
             order by p.sort_order, p.price_monthly_paise)
      from plans p
      where p.is_active and p.visibility = 'public'), '[]'::jsonb),
    'captured_at', to_jsonb(now())
  );
$$;

create or replace function publish_website(p_note text default null)
returns jsonb
language plpgsql
security definer
set search_path = public, app
as $$
declare
  v_admin uuid;
  v_next  integer;
  v_id    bigint;
begin
  if not app.is_super_admin() then
    raise exception 'only a platform super admin may publish the website'
      using errcode = 'insufficient_privilege';
  end if;

  select id into v_admin from platform_admins where auth_user_id = auth.uid();

  select coalesce(max(version_no), 0) + 1 into v_next from website_publications;

  update website_publications set is_current = false where is_current;

  insert into website_publications (version_no, snapshot, note, is_current, published_by)
  values (v_next, app.website_snapshot(), nullif(btrim(p_note), ''), true, v_admin)
  returning id into v_id;

  -- entity_id is a uuid column and a publication is numbered, not keyed by
  -- one, so the version goes where a reader will look for it rather than
  -- being cast into a column that cannot hold it.
  insert into audit_logs (actor_kind, actor_admin_id, actor_auth_user_id, action,
                          entity_table, reason, updated_value)
  values ('platform_admin', v_admin, auth.uid(), 'website.published',
          'website_publications', nullif(btrim(p_note), ''),
          jsonb_build_object('version_no', v_next, 'id', v_id));

  return jsonb_build_object('version_no', v_next, 'published_at', now());
end;
$$;

comment on function publish_website(text) is
  'Snapshots every live piece of website content and makes it the version the public reads. Super admin only.';

create or replace function rollback_website(p_version_no integer, p_note text default null)
returns jsonb
language plpgsql
security definer
set search_path = public, app
as $$
declare
  v_admin uuid;
  v_old   jsonb;
  v_next  integer;
  v_id    bigint;
begin
  if not app.is_super_admin() then
    raise exception 'only a platform super admin may roll the website back'
      using errcode = 'insufficient_privilege';
  end if;

  select snapshot into v_old from website_publications where version_no = p_version_no;
  if v_old is null then
    raise exception 'there is no published version %', p_version_no
      using errcode = 'no_data_found';
  end if;

  select id into v_admin from platform_admins where auth_user_id = auth.uid();
  select coalesce(max(version_no), 0) + 1 into v_next from website_publications;

  update website_publications set is_current = false where is_current;

  -- A rollback is a new publication carrying an old snapshot, never a
  -- deletion of what came after. The history stays a truthful record of
  -- what the public saw and when, which is the only reason to keep it.
  insert into website_publications (version_no, snapshot, note, is_current,
                                    rolled_back_from, published_by)
  values (v_next, v_old, nullif(btrim(p_note), ''), true, p_version_no, v_admin)
  returning id into v_id;

  insert into audit_logs (actor_kind, actor_admin_id, actor_auth_user_id, action,
                          entity_table, reason, previous_value, updated_value)
  values ('platform_admin', v_admin, auth.uid(), 'website.rolled_back',
          'website_publications', nullif(btrim(p_note), ''),
          jsonb_build_object('version_no', p_version_no),
          jsonb_build_object('version_no', v_next, 'id', v_id,
                             'rolled_back_from', p_version_no));

  return jsonb_build_object('version_no', v_next, 'rolled_back_from', p_version_no);
end;
$$;

-- ---------------------------------------------------------------------
-- Row level security
-- ---------------------------------------------------------------------
-- Reading is open to any platform admin, so support staff can see what
-- the site says. Writing is super admin only, which is what the brief
-- asks for in as many words.
do $$
declare t text;
begin
  foreach t in array array[
    'website_documents','website_media','website_features','website_solutions',
    'website_testimonials','website_faqs','website_legal_pages','website_showcase'
  ] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('drop policy if exists %I on public.%I', t || '_admin_read', t);
    execute format('drop policy if exists %I on public.%I', t || '_super_write', t);
    execute format(
      'create policy %I on public.%I for select to public using (app.is_platform_admin())',
      t || '_admin_read', t);
    execute format(
      'create policy %I on public.%I for all to public
         using (app.is_super_admin()) with check (app.is_super_admin())',
      t || '_super_write', t);
    -- anon never reads the editing tables: this is a grant, not a policy,
    -- so no future policy can hand it back by accident.
    execute format('revoke all on public.%I from anon', t);
    execute format('grant select, insert, update, delete on public.%I to authenticated', t);
  end loop;
end $$;

alter table website_publications enable row level security;

drop policy if exists website_publications_public_read on website_publications;
drop policy if exists website_publications_admin_read on website_publications;
drop policy if exists website_publications_super_write on website_publications;

-- The one thing a signed-out visitor may read, and only the live one.
create policy website_publications_public_read on website_publications
  for select to public using (is_current);

create policy website_publications_admin_read on website_publications
  for select to public using (app.is_platform_admin());

create policy website_publications_super_write on website_publications
  for all to public
  using (app.is_super_admin()) with check (app.is_super_admin());

grant select on website_publications to anon, authenticated;
revoke insert, update, delete on website_publications from anon, authenticated;

-- Revoking from anon alone does nothing: every function is granted to
-- PUBLIC when it is created, and anon inherits that. The revoke has to
-- name PUBLIC, and then the grant names who may actually call it. The
-- assertion at the end of this file exists because this was got wrong
-- here first, and the migration refused to apply until it was right.
revoke execute on function publish_website(text) from public;
revoke execute on function rollback_website(integer, text) from public;
revoke execute on function app.website_snapshot() from public;
grant execute on function publish_website(text) to authenticated;
grant execute on function rollback_website(integer, text) to authenticated;

-- ---------------------------------------------------------------------
-- The audit trail
-- ---------------------------------------------------------------------
do $$
declare t text;
begin
  foreach t in array array[
    'website_documents','website_media','website_features','website_solutions',
    'website_testimonials','website_faqs','website_legal_pages','website_showcase'
  ] loop
    execute format('drop trigger if exists %I on public.%I', 'audit_' || t, t);
    execute format(
      'create trigger %I after insert or update or delete on public.%I
         for each row execute function app.audit_row(%L)',
      'audit_' || t, t, replace(t, '_', '.'));
  end loop;
end $$;

-- ---------------------------------------------------------------------
-- The sections, with the settings the brief fixes
-- ---------------------------------------------------------------------
-- Every switch that lets the outside world in starts off. Public sign-up,
-- live payments and WhatsApp are each named as "disabled" or "inactive by
-- default" in the brief, so they are seeded that way here rather than
-- left to whoever first opens the screen. A default that has to be
-- remembered is not a default.
insert into website_documents (key, label, content) values
  ('general',     'General settings', jsonb_build_object(
      'site_name', 'TableTap',
      'tagline', '',
      'launched', false)),
  ('homepage',    'Homepage', '{}'::jsonb),
  ('branding',    'Branding and appearance', jsonb_build_object(
      'primary', '#C2410C', 'accent', '#F59E0B',
      'background', '#FFF7ED', 'ink', '#292524')),
  ('header',      'Header and navigation', jsonb_build_object('links', '[]'::jsonb)),
  ('footer',      'Footer', jsonb_build_object('columns', '[]'::jsonb, 'note', '')),
  ('contact',     'Contact details', '{}'::jsonb),
  ('social',      'Social media', jsonb_build_object('links', '[]'::jsonb)),
  ('seo',         'SEO settings', jsonb_build_object(
      'title', '', 'description', '', 'index', false)),
  ('animations',  'Animations', jsonb_build_object('enabled', true, 'respect_reduced_motion', true)),
  ('domain',      'Domain settings', jsonb_build_object(
      'intended_domain', '',
      'note', 'This records the domain the site is meant to answer on. It does not change DNS: those records are changed by a person, deliberately, at the registrar.')),
  ('controls',    'Website controls', jsonb_build_object(
      'maintenance_mode', false,
      'public_registration', false,
      'live_payments', false,
      'show_whatsapp', false))
on conflict (key) do nothing;

-- ---------------------------------------------------------------------
-- Prove the boundary rather than describe it
-- ---------------------------------------------------------------------
do $check$
declare t text;
begin
  foreach t in array array[
    'website_documents','website_media','website_features','website_solutions',
    'website_testimonials','website_faqs','website_legal_pages','website_showcase'
  ] loop
    if has_table_privilege('anon', 'public.' || t, 'select') then
      raise exception '% is readable by a signed-out visitor; drafts would leak', t;
    end if;
  end loop;

  if not has_table_privilege('anon', 'public.website_publications', 'select') then
    raise exception 'the public site cannot read what was published';
  end if;
  if has_table_privilege('anon', 'public.website_publications', 'insert')
     or has_table_privilege('anon', 'public.website_publications', 'update') then
    raise exception 'a signed-out visitor can change what the website says';
  end if;
  if has_function_privilege('anon', 'public.publish_website(text)', 'execute') then
    raise exception 'a signed-out visitor can publish the website';
  end if;
end
$check$;

-- ---------------------------------------------------------------------
-- Where the pictures live
-- ---------------------------------------------------------------------
-- Guarded, because the test harness is PGlite and has no storage schema.
do $storage$
begin
  if not exists (select 1 from information_schema.schemata where schema_name = 'storage') then
    raise notice 'no storage schema here; skipping the website-media bucket';
    return;
  end if;

  insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
  values ('website-media', 'website-media', true, 10485760,
          array['image/png','image/jpeg','image/webp','image/svg+xml','image/avif'])
  on conflict (id) do update
    set public = excluded.public,
        file_size_limit = excluded.file_size_limit,
        allowed_mime_types = excluded.allowed_mime_types;

  drop policy if exists website_media_public_read on storage.objects;
  drop policy if exists website_media_super_write on storage.objects;

  -- Anyone may look at a picture on the public site; only a super admin
  -- may put one there or take one away.
  create policy website_media_public_read on storage.objects
    for select to public using (bucket_id = 'website-media');

  create policy website_media_super_write on storage.objects
    for all to public
    using (bucket_id = 'website-media' and app.is_super_admin())
    with check (bucket_id = 'website-media' and app.is_super_admin());
end
$storage$;
