-- =====================================================================
-- 0045 — The same default-privilege problem, one layer down
--
-- 0043 took back the table privileges Supabase grants by default. The
-- linter then pointed out that the function layer was untouched, by
-- reporting that `anon` can call `anonymise_customer` — a function 0037
-- grants `to authenticated` and nobody else. It can, because Supabase also
-- runs `grant execute on all functions in schema public to anon`, and PostgREST
-- publishes every one of them at /rest/v1/rpc/<name>.
--
-- Measured before this file: 277 functions in `public` were callable by
-- anon. This design grants exactly 9.
--
-- WHAT WAS AND WAS NOT AT RISK
--
-- Every one of those RPCs opens with its own authorisation check against
-- app.staff_can() or app.current_dining_session_id(), and an anon caller has
-- no staff row, so they fail closed — anonymise_customer refuses anyone
-- without `crm.export`, apply_bill_discount anyone without `bill.discount`,
-- and so on. That is what the 192 behavioural tests establish, and it is why
-- this is hardening rather than an incident.
--
-- But "every function fails closed on its own" is a claim that has to hold
-- for all 277, forever, including the next one somebody adds. The grant list
-- is the claim that only 9 of them are reachable at all, and it is worth
-- having back.
-- =====================================================================

revoke execute on all functions in schema public from anon;

alter default privileges in schema public
  revoke execute on functions from anon;

-- The nine a dining guest actually calls. Each is the only way a guest can
-- write anything at all: they hold SELECT on tables and no write privilege
-- whatsoever since 0043.
grant execute on function place_order(uuid, text, jsonb, double precision, double precision, double precision, text) to anon;
grant execute on function create_service_request(uuid, uuid, text)       to anon;
grant execute on function request_bill(uuid)                             to anon;
grant execute on function create_upi_payment_request(uuid, uuid)         to anon;
grant execute on function claim_upi_payment(uuid, text, text)            to anon;
grant execute on function request_cash_payment(uuid, uuid)               to anon;
grant execute on function open_table_session(text, smallint)             to anon;
grant execute on function raise_payment_dispute(uuid, text, text, uuid, bigint) to anon;
grant execute on function raise_complaint(uuid, text, text, smallint, uuid)     to anon;

-- `app` is untouched on purpose. 0020 grants execute on everything in it to
-- anon because every policy on every table calls into it —
-- app.current_dining_session_id(), app.is_customer_of_session(),
-- app.staff_can(). Revoking that does not harden anything; it makes every
-- policy in the schema fail to evaluate.

-- `authenticated` is also left as it stands. Unlike anon it is a signed-in
-- staff member who legitimately needs most of these RPCs, the grants are
-- written out one by one in 0022 through 0042, and every function resolves
-- the caller through app.current_staff() before acting — so a manager at one
-- restaurant calling another's bill RPC is refused on tenancy, not on the
-- grant. Re-deriving ~50 signatures here to restate what those files already
-- say would add transcription risk for no boundary that is not already held.

do $assert$
declare
  v_reachable integer;
begin
  -- Extension functions are excluded, and cannot be included: PostgreSQL
  -- grants EXECUTE on a new function to PUBLIC, and `revoke ... from anon`
  -- cannot take back a privilege held through PUBLIC rather than granted to
  -- anon by name. pg_trgm and btree_gist therefore stay callable by anyone,
  -- here and on Supabase alike. They are similarity() and the gbt_* operator
  -- support functions — no tenant data, no side effects. What this counts is
  -- the surface this schema is responsible for.
  select count(*) into v_reachable
  from pg_proc p
  join pg_namespace n on n.oid = p.pronamespace
  left join pg_depend d
    on d.objid = p.oid and d.classid = 'pg_proc'::regclass and d.deptype = 'e'
  where n.nspname = 'public' and p.prokind = 'f'
    and d.objid is null
    and has_function_privilege('anon', p.oid, 'EXECUTE');

  if v_reachable <> 9 then
    raise exception
      'anon can call % function(s) in public; the guest surface is exactly 9', v_reachable;
  end if;

  -- And the guest path still works end to end.
  if not has_function_privilege('anon',
        'place_order(uuid,text,jsonb,double precision,double precision,double precision,text)',
        'EXECUTE') then
    raise exception 'the guest can no longer place an order';
  end if;
  if not has_schema_privilege('anon', 'app', 'USAGE') then
    raise exception 'anon lost USAGE on app; every policy would stop evaluating';
  end if;
end
$assert$;
