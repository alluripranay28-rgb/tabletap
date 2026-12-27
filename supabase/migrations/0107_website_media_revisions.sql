-- Media references are permanent slot addresses. Versions change only the
-- contents of a media asset, never draft documents or publication snapshots.
create table public.website_media_revisions (
  media_id uuid not null references public.website_media(id) on delete restrict,
  version_no integer not null check (version_no > 0),
  storage_path text,
  mime_type text,
  alt_text text not null check (app.website_text_is_safe(alt_text) and length(alt_text) <= 500),
  description text check (app.website_text_is_safe(description) and length(description) <= 1000),
  created_at timestamptz not null default now(),
  created_by uuid references public.platform_admins(id) on delete set null,
  primary key (media_id, version_no)
);
alter table public.website_media_revisions enable row level security;
create policy website_media_revisions_admin_read on public.website_media_revisions
  for select to authenticated using (app.is_platform_admin());
revoke all on public.website_media_revisions from public, anon, authenticated;
grant select on public.website_media_revisions to authenticated;

create or replace function public.save_website_media_revision(
  p_media_id uuid, p_expected_version integer, p_alt_text text,
  p_description text, p_storage_path text default null, p_restore_version integer default null
) returns integer
language plpgsql security definer set search_path = public, app
as $$
declare
  m public.website_media%rowtype;
  v public.website_media_revisions%rowtype;
  prev integer;
  new_path text;
  new_mime text;
  admin_id uuid;
  object_size bigint;
begin
  if not app.is_super_admin() then
    raise exception 'only a platform super admin may edit website media' using errcode = '42501';
  end if;
  select * into strict m from public.website_media where id = p_media_id and is_active for update;
  select * into v from public.website_media_revisions
    where media_id = m.id order by version_no desc limit 1;
  prev := coalesce(v.version_no, 0);
  if p_expected_version is distinct from prev then
    raise exception 'Media changed since it was opened. Reopen it before saving.' using errcode = '40001';
  end if;
  if p_restore_version is not null then
    if p_storage_path is not null then raise exception 'Cannot replace and restore in one operation'; end if;
    if p_restore_version = 0 then
      new_path := null; new_mime := m.mime_type; p_alt_text := m.alt_text; p_description := m.title;
    else
      select * into strict v from public.website_media_revisions
        where media_id = m.id and version_no = p_restore_version;
      new_path := v.storage_path; new_mime := v.mime_type; p_alt_text := v.alt_text; p_description := v.description;
    end if;
  elsif p_storage_path is not null then
    if p_storage_path !~ ('^site/replacements/' || m.id::text || '/[0-9a-f-]{36}\.(jpg|png|webp|gif|avif|mp4|webm)$') then
      raise exception 'Invalid website media replacement path';
    end if;
    if not exists (select 1 from information_schema.schemata where schema_name = 'storage') then
      raise exception 'Website storage unavailable';
    end if;
    select metadata->>'mimetype', (metadata->>'size')::bigint into new_mime, object_size
      from storage.objects where bucket_id = 'website-media' and name = p_storage_path;
    if new_mime is null or new_mime not in ('image/jpeg','image/png','image/webp','image/gif','image/avif','video/mp4','video/webm')
       or object_size is null or object_size <= 0 or object_size > 10485760 then
      raise exception 'Replacement must be an allowed media file of at most 10 MiB';
    end if;
    new_path := p_storage_path;
  else
    new_path := v.storage_path; new_mime := coalesce(v.mime_type, m.mime_type);
  end if;
  if p_alt_text is null or not app.website_text_is_safe(p_alt_text) or length(p_alt_text) > 500
     or not app.website_text_is_safe(p_description) or length(p_description) > 1000 then
    raise exception 'Invalid media text';
  end if;
  select id into admin_id from public.platform_admins where auth_user_id = auth.uid();
  insert into public.website_media_revisions(media_id, version_no, storage_path, mime_type, alt_text, description, created_by)
    values(m.id, prev + 1, new_path, new_mime, p_alt_text, p_description, admin_id);
  insert into public.audit_logs(actor_kind, actor_admin_id, actor_auth_user_id, action, entity_table, entity_id, previous_value, updated_value)
    values ('platform_admin', admin_id, auth.uid(), 'website.media_edited', 'website_media', m.id,
      jsonb_build_object('version_no', prev), jsonb_build_object('version_no', prev + 1, 'restored_from', p_restore_version));
  return prev + 1;
end;
$$;
revoke execute on function public.save_website_media_revision(uuid, integer, text, text, text, integer) from public, anon;
grant execute on function public.save_website_media_revision(uuid, integer, text, text, text, integer) to authenticated;

-- Expose only metadata for original asset URLs actually referenced by the
-- current public snapshot; never expose draft or historical media metadata.
create or replace function public.published_website_media(p_urls text[])
returns table(source_url text, storage_path text, mime_type text, alt_text text, description text)
language sql stable security definer set search_path = public, app
as $$
  select distinct on (m.url) m.url, r.storage_path, r.mime_type, r.alt_text, r.description
  from public.website_media m
  join lateral (select * from public.website_media_revisions x where x.media_id = m.id
                order by x.version_no desc limit 1) r on true
  where m.is_active and m.url = any(p_urls)
    and exists (
      select 1 from public.website_publications p where p.is_current and (
        p.snapshot #>> '{documents,homepage,hero_image}' = m.url
        or exists (select 1 from jsonb_array_elements(
          coalesce(p.snapshot->'features','[]'::jsonb) || coalesce(p.snapshot->'solutions','[]'::jsonb)
          || coalesce(p.snapshot->'showcase','[]'::jsonb) || coalesce(p.snapshot->'testimonials','[]'::jsonb)
        ) item where item->>'media_url' = m.url)
      )
    )
  order by m.url, r.created_at desc, m.id;
$$;
revoke execute on function public.published_website_media(text[]) from public;
grant execute on function public.published_website_media(text[]) to anon, authenticated;

-- Preserve the original bucket and its 10 MiB cap. Replacement objects
-- use unique immutable addresses so browser/CDN caches cannot serve stale bytes.
do $$
begin
  if not exists (select 1 from information_schema.schemata where schema_name = 'storage') then return; end if;
  update storage.buckets set allowed_mime_types =
    array['image/png','image/jpeg','image/webp','image/svg+xml','image/avif','image/gif','video/mp4','video/webm']
    where id = 'website-media';
  -- Existing public reads and super-admin upload policies are left intact.
  -- Never let old revision bytes be overwritten or removed via Storage API.
  create policy website_media_keep_replacements_update on storage.objects as restrictive
    for update to public using (bucket_id <> 'website-media' or name not like 'site/replacements/%')
    with check (bucket_id <> 'website-media' or name not like 'site/replacements/%');
  create policy website_media_keep_replacements_delete on storage.objects as restrictive
    for delete to public using (bucket_id <> 'website-media' or name not like 'site/replacements/%');
end $$;
