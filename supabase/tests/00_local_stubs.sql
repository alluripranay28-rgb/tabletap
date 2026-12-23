-- =====================================================================
-- 00_local_stubs.sql
--
-- LOCAL VERIFICATION ONLY. Never applied to a Supabase project — Supabase
-- provides all of this. It exists so the migrations can be applied to a
-- stock Postgres (PGlite, or a plain `docker run postgres`) and actually
-- executed, rather than only eyeballed.
-- =====================================================================

create schema if not exists auth;

-- Supabase's roles, so the GRANT/REVOKE statements in 0020 and the RPC files
-- resolve. nologin is fine: nothing here authenticates.
do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then
    create role anon nologin noinherit;
  end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then
    create role authenticated nologin noinherit;
  end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role') then
    create role service_role nologin noinherit bypassrls;
  end if;
end
$$;

create table if not exists auth.users (
  id              uuid primary key default gen_random_uuid(),
  email           text,
  phone           text,
  raw_app_meta_data jsonb not null default '{}'::jsonb,
  created_at      timestamptz not null default now()
);

-- Supabase derives these from the request's JWT. Locally they read a GUC the
-- test harness sets, which is also exactly how the real ones behave.
create or replace function auth.uid()
returns uuid
language sql
stable
as $$
  select nullif(
    coalesce(
      current_setting('request.jwt.claims', true)::jsonb ->> 'sub',
      current_setting('request.jwt.claim.sub', true),
      ''
    ), ''
  )::uuid;
$$;

create or replace function auth.jwt()
returns jsonb
language sql
stable
as $$
  select coalesce(
    nullif(current_setting('request.jwt.claims', true), '')::jsonb,
    '{}'::jsonb
  );
$$;

create or replace function auth.role()
returns text
language sql
stable
as $$
  select coalesce(current_setting('request.jwt.claims', true)::jsonb ->> 'role', 'anon');
$$;
