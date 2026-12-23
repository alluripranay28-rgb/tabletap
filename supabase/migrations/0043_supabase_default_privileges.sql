-- =====================================================================
-- 0043 — Undo Supabase's blanket default privileges
--
-- Found by applying this schema to a real Supabase project for the first
-- time. PGlite could never have shown it, because it is not a property of
-- the schema at all: it is the platform's own setup.
--
-- Supabase runs, on every project:
--     grant all on all tables in schema public to anon, authenticated, service_role;
--     alter default privileges in schema public grant all on tables to ...;
--
-- so every table these migrations create is born with ALL privileges for
-- anon and authenticated, whatever 0025 then grants. Measured on the live
-- project before this file ran:
--
--     anon          INSERT on 119 tables, DELETE on 119, TRUNCATE on 127
--     authenticated TRUNCATE on 132
--
-- against a design that gives anon SELECT and nothing else (0025:36), with
-- every guest write going through a SECURITY DEFINER RPC.
--
-- WHAT WAS AND WAS NOT AT RISK
--
-- Row-level security still covered SELECT, INSERT, UPDATE and DELETE: RLS is
-- enabled on all 111 tables and the policy set is byte-identical to the one
-- the test suite exercises, so the extra privileges bought nobody a row they
-- could not already reach. Nothing was exposed through PostgREST.
--
-- TRUNCATE is the exception, and the reason this file is not merely tidy:
-- **RLS does not apply to TRUNCATE at all.** No policy is consulted. The only
-- thing standing between `anon` and an empty `invoices` table was that
-- PostgREST exposes no TRUNCATE verb and the anon role cannot open a
-- connection. That is a property of today's client surface, not a boundary
-- this schema controls — exactly the kind of thing a privilege layer is
-- supposed to settle for good.
--
-- The repository's own claim was also false in production: `db:verify` prints
-- "the guest path has exactly the privileges it needs" after checking that
-- anon lacks INSERT on orders. True under PGlite; false here until now.
-- =====================================================================

-- anon writes nothing, ever. It has no table-level write in this design, so
-- there is nothing to grant back.
revoke insert, update, delete, truncate, references, trigger
  on all tables in schema public from anon;

-- authenticated keeps the writes 0025, 0026, 0031 and 0033 define, including
-- the column-level UPDATE grants those files build by name. None of them
-- grants these three, so revoking them takes nothing the design gave.
revoke truncate, references, trigger
  on all tables in schema public from authenticated;

-- Stop the next table inheriting them again. Default privileges are recorded
-- per granting role, so this covers tables created by the role that runs the
-- migrations; a table created by another role could still arrive with the
-- platform defaults, which is why the assertion below is worth keeping.
alter default privileges in schema public
  revoke all on tables from anon;
alter default privileges in schema public
  revoke truncate, references, trigger on tables from authenticated;

-- =====================================================================
-- Assertions.
--
-- The oid form of has_table_privilege, never format('public.%I', ...): SQL
-- does not promise that AND short-circuits in a WHERE clause, and building a
-- name for a row the schema filter has not yet rejected is what made
-- 0025 fail on this platform with 'relation "public.saml_providers" does not
-- exist'. An oid taken from the catalogue cannot name a missing relation.
-- =====================================================================
do $assert$
declare
  v_anon_writes integer;
  v_truncate    integer;
begin
  select count(*) into v_anon_writes
  from pg_class c
  join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public'
    and c.relkind in ('r', 'p')
    and (has_table_privilege('anon', c.oid, 'INSERT')
      or has_table_privilege('anon', c.oid, 'UPDATE')
      or has_table_privilege('anon', c.oid, 'DELETE'));

  if v_anon_writes > 0 then
    raise exception
      'anon still holds a write privilege on % table(s); a guest writes only through SECURITY DEFINER RPCs',
      v_anon_writes;
  end if;

  select count(*) into v_truncate
  from pg_class c
  join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public'
    and c.relkind in ('r', 'p')
    and (has_table_privilege('anon', c.oid, 'TRUNCATE')
      or has_table_privilege('authenticated', c.oid, 'TRUNCATE'));

  if v_truncate > 0 then
    raise exception
      'TRUNCATE still granted on % table(s); row-level security does not apply to TRUNCATE',
      v_truncate;
  end if;
end
$assert$;

-- The guest path must still work: SELECT and the RPCs it reaches the data
-- through are untouched by the revokes above.
do $assert$
begin
  if not has_table_privilege('anon', 'public.orders', 'SELECT') then
    raise exception 'the guest can no longer read orders; the revoke was too broad';
  end if;
  if not has_function_privilege('anon',
        'place_order(uuid,text,jsonb,double precision,double precision,double precision,text)',
        'EXECUTE') then
    raise exception 'the guest can no longer place an order';
  end if;
end
$assert$;
