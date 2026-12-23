-- =====================================================================
-- 0025_grants.sql
-- Table and view privileges for the API roles.
--
-- RLS decides *which rows* a caller may touch; GRANT decides whether they
-- may address the relation at all. Both are needed, and relying on a
-- project's ALTER DEFAULT PRIVILEGES makes the schema unreproducible on a
-- stock Postgres. So the grants are stated here, explicitly.
--
-- This migration must run last, and must be re-run (or extended) whenever a
-- later migration adds a relation.
-- Modules: 60, 69
-- =====================================================================

grant usage on schema public to anon, authenticated, service_role;

-- The app schema must be reachable by the client roles, and this grant is
-- load-bearing for the whole design rather than a convenience.
--
-- Every policy in 0020 calls app.tenant_scope(), app.staff_can() or
-- app.current_dining_session_id(), and a policy expression is evaluated with
-- the querying role's privileges. The security_invoker views do the same with
-- app.session_billing_eligible() and app.sessions_in_bill_group(). Without
-- USAGE here, those calls fail for anon and authenticated and every policy
-- that depends on them fails with them — on a managed Postgres this surfaces
-- as "permission denied for schema app" on queries that look like RLS bugs.
--
-- It grants no new reach: the schema is not exposed over PostgREST (see its
-- comment in 0001), so these roles can only arrive at these functions through
-- a policy or a view that already decided to call them.
grant usage on schema app to anon, authenticated, service_role;

-- Guests are read-only at the table level. Everything a guest changes —
-- placing an order, requesting the bill, claiming a payment — goes through a
-- SECURITY DEFINER function, so there is no reason to hand them DML.
grant select on all tables in schema public to anon;

-- Signed-in staff get DML; RLS is what actually decides each row. This is the
-- standard Supabase shape and is safe only because every table in 0020 has
-- RLS enabled, which scripts/verify-schema.mjs asserts on every run.
grant select, insert, update, delete on all tables in schema public to authenticated;

grant usage, select on all sequences in schema public to authenticated;
grant usage, select on all sequences in schema public to anon;

-- The audit trail is append-only to everyone but the service role. 0020
-- grants it no INSERT/UPDATE/DELETE policy; revoking the privilege as well
-- means a future policy added by accident still cannot open it.
revoke insert, update, delete on audit_logs from anon, authenticated;

-- Credential-bearing tables are never addressed directly by a client. Staff
-- read connection state through v_whatsapp_status, which omits the
-- ciphertext columns; configuration changes go through the owner dashboard's
-- server routes using the service role.
revoke select on whatsapp_connections from anon, authenticated;
revoke all on pos_integrations from anon;
revoke select on print_agents from anon;

-- Platform-only tables.
revoke all on platform_admins from anon, authenticated;
revoke insert, update, delete on plans, plan_features, feature_flags,
  permissions, role_default_permissions, notification_events,
  subscription_invoices, subscription_payments, subscription_credit_notes,
  subscription_events, restaurant_feature_overrides
  from anon, authenticated;
revoke all on subscription_invoices, subscription_payments,
  subscription_credit_notes, subscription_events from anon;

-- Views. security_invoker = true means each one still runs under the
-- caller's RLS, so granting SELECT does not widen anything.
do $grants$
declare v record;
begin
  for v in select viewname from pg_views where schemaname = 'public' loop
    execute format('grant select on public.%I to authenticated', v.viewname);
  end loop;
end
$grants$;

-- Guests need the bill preview on their own table; the rest are staff views.
grant select on v_session_bill_preview to anon;

-- =====================================================================
-- Sanity assertions. A grant that silently failed is worse than no grant.
-- =====================================================================
do $assert$
declare
  v_missing integer;
begin
  -- The oid form of has_table_privilege, not format('public.%I', ...).
  --
  -- SQL does not promise that AND short-circuits in a WHERE clause: the
  -- planner may evaluate has_table_privilege() before the schema filter, and
  -- on Supabase it does. A name built for an auth-schema table then resolves
  -- to a public one that does not exist, and the whole migration fails with
  -- 'relation "public.saml_providers" does not exist'. Taking the oid
  -- straight from the catalogue cannot name a relation that is not there,
  -- whatever order the quals run in.
  select count(*) into v_missing
  from pg_class c
  join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public'
    and c.relkind in ('r', 'p')
    and not has_table_privilege('authenticated', c.oid, 'SELECT');
  -- platform_admins and whatsapp_connections are intentionally withheld.
  if v_missing > 2 then
    raise exception '% public tables are unreadable by authenticated; expected at most 2', v_missing;
  end if;
end
$assert$;
