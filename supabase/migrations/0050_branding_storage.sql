-- =====================================================================
-- 0050 — Where a restaurant's own logo and banner live
--
-- Unlike the dish photographs in 0046, these are genuinely per-tenant: a
-- logo is the one image that must not be shared. So this is a separate
-- bucket with a path that starts with the restaurant's id, and a policy
-- that lets a restaurant write only inside its own folder.
--
-- The upload goes straight from the owner's browser to storage under their
-- own JWT, not through the web app. Routing a multi-megabyte image through
-- a Node process to re-upload it adds a hop, a memory spike and a timeout
-- for no authorisation that the policy below does not already make.
--
-- GUARDED, because storage is a Supabase schema and the test harness runs
-- Postgres in WebAssembly with no storage extension at all. Without the
-- guard every local verification run would fail on a schema that is not a
-- property of this application. The guard is the honest shape of the
-- problem: this file configures the platform, and the platform is the one
-- thing the tests cannot stand in for.
-- =====================================================================

do $storage$
begin
  if not exists (select 1 from information_schema.schemata where schema_name = 'storage') then
    raise notice 'no storage schema (PGlite) — branding bucket skipped';
    return;
  end if;

  insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
  values ('restaurant-branding', 'restaurant-branding', true, 5242880,
          array['image/png','image/jpeg','image/webp','image/svg+xml'])
  on conflict (id) do update
    set public = excluded.public,
        file_size_limit = excluded.file_size_limit,
        allowed_mime_types = excluded.allowed_mime_types;

  -- Public read: a guest scanning a QR has no account, and the logo is on
  -- the first screen they see.
  execute $p$
    drop policy if exists branding_public_read on storage.objects;
    create policy branding_public_read on storage.objects
      for select to public
      using (bucket_id = 'restaurant-branding');
  $p$;

  -- Write only inside your own folder, and only with config.branding.
  -- The first path segment is the restaurant id, so a manager at one
  -- restaurant cannot replace another's logo — the same tenant boundary
  -- every table in this schema already enforces, applied to files.
  execute $p$
    drop policy if exists branding_tenant_write on storage.objects;
    create policy branding_tenant_write on storage.objects
      for all to authenticated
      using (
        bucket_id = 'restaurant-branding'
        and (storage.foldername(name))[1] = app.current_restaurant_id()::text
        and app.staff_can('config.branding')
      )
      with check (
        bucket_id = 'restaurant-branding'
        and (storage.foldername(name))[1] = app.current_restaurant_id()::text
        and app.staff_can('config.branding')
      );
  $p$;

  raise notice 'restaurant-branding bucket and policies ready';
end
$storage$;
