-- =====================================================================
-- 0044 — What Supabase's own database linter found
--
-- Run against the live project after 0043. Two of the five findings were
-- worth acting on; the other three are reported here with the reasoning for
-- leaving them, so nobody re-opens the question later.
-- =====================================================================

-- ---------------------------------------------------------------------
-- ERROR: security_definer_view — public.v_job_schedule
--
-- Every other view in this schema is created `with (security_invoker = true)`
-- so it runs under the querying user's policies. This one was created without
-- it and so ran as its owner. It happens to be harmless — it selects from a
-- VALUES list and touches no table, so there is no RLS for it to bypass —
-- but it was the only view out of 22 that broke the rule, and a view that is
-- later edited to read a table would then silently bypass tenant isolation.
-- ---------------------------------------------------------------------
alter view v_job_schedule set (security_invoker = true);

-- ---------------------------------------------------------------------
-- WARN: function_search_path_mutable — 8 functions in `app`
--
-- Severity first, because the linter does not distinguish it: all eight are
-- SECURITY INVOKER, not DEFINER. They run with the caller's own privileges,
-- so a hijacked search_path buys an attacker nothing they could not already
-- do as themselves. And `anon` and `authenticated` hold CREATE on no schema
-- at all — public and app included — so there is nowhere to plant a shadow
-- table in the first place.
--
-- It is still worth pinning. Two of the eight —
-- app.current_dining_session_id and app.is_customer_of_session — are policy
-- predicates evaluated for every guest request, and a predicate whose name
-- resolution depends on the caller's settings is a bad thing to leave lying
-- around on the assumption that CREATE stays revoked forever.
-- ---------------------------------------------------------------------
alter function app.touch_updated_at()                      set search_path = public, app;
alter function app.attach_updated_at(regclass)             set search_path = public, app;
alter function app.distance_metres(double precision, double precision,
                                   double precision, double precision)
                                                           set search_path = public, app;
alter function app.current_dining_session_id()             set search_path = public, app;
alter function app.is_customer_of_session(uuid)            set search_path = public, app;
alter function app.set_reservation_hold_until()            set search_path = public, app;
alter function app.log_order_item_event()                  set search_path = public, app;
alter function app.assert_splits_balance()                 set search_path = public, app;

-- ---------------------------------------------------------------------
-- NOT ACTED ON, deliberately
--
-- WARN extension_in_public (pg_trgm, btree_gist)
--   0001 creates both with `create extension if not exists`, which puts them
--   in public on this platform. Moving them with ALTER EXTENSION SET SCHEMA
--   would touch the operator classes behind restaurants_name_trgm_idx and the
--   gist exclusion constraints on reservations, for a warning with no
--   security consequence here: their functions are harmless, and `anon`
--   cannot create anything that would shadow them. Left alone rather than
--   risk the indexes; revisit when there is a maintenance window and a
--   restore to hand.
--
-- WARN anon_security_definer_function_executable (58)
-- WARN authenticated_security_definer_function_executable (58)
--   This is the design, not a defect. A guest holds SELECT and nothing else;
--   every write it makes goes through a SECURITY DEFINER RPC that checks
--   authorisation itself — place_order, request_bill, claim_upi_payment and
--   the rest. Those functions being executable by anon is precisely the
--   mechanism. The linter flags the shape because it cannot see that each one
--   opens with its own permission check; the 192 behavioural tests are what
--   establish that they do.
-- ---------------------------------------------------------------------

do $assert$
declare
  v_bad integer;
begin
  select count(*) into v_bad
  from pg_class c
  join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public' and c.relkind = 'v'
    and coalesce(c.reloptions::text, '') not like '%security_invoker=true%';
  if v_bad > 0 then
    raise exception '% view(s) still run as their owner rather than the caller', v_bad;
  end if;

  select count(*) into v_bad
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'app' and p.prokind = 'f' and p.proconfig is null;
  if v_bad > 0 then
    raise exception '% function(s) in app still have a mutable search_path', v_bad;
  end if;
end
$assert$;
