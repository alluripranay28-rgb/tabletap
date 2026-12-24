-- 0081_fix_guest_session_entry.sql
--
-- Two defects in the guest session endpoint, /api/session. Both were found by
-- deploying 0001-0080 onto an empty project and then calling the real REST API,
-- which is the only way either of them shows up: a clean apply reports success
-- for both, and the live database hides the first one behind a grant that no
-- migration asks for.
--
-- 1. open_table_session is not callable by service_role.
--
--    0024 revokes it from public and grants it `to anon, authenticated`; 0045
--    re-grants `to anon`. But apps/web/src/app/api/session/route.ts:30 builds a
--    service-role client and calls it at line 37, so the call arrives as
--    service_role and is refused. That is the guest entry point: scanning a
--    table QR code opens a dining session through exactly this path, so on a
--    clean deploy a guest cannot open a table at all. The live database only
--    works because service_role there holds execute on nearly every public
--    function -- drift, not intent, and the same drift that hid the print-agent
--    bug fixed in 0080.
--
-- 2. verify_session_token is not reachable over PostgREST at all.
--
--    0024 defines it as `app.verify_session_token(uuid, text)` and its own
--    comment says "The API calls this before minting the short-lived JWT".
--    PostgREST exposes only `public`, and route.ts:63 calls
--    `.rpc('verify_session_token')` with no schema override, so the request
--    resolves to public.verify_session_token, which does not exist. Confirmed
--    against the live REST API, which answers:
--
--      404 PGRST202 - Could not find the function
--      public.verify_session_token(p_session_id, p_token) in the schema cache
--
--    The route destructures `{ data: ok }` and does not inspect the error, so
--    `ok` is null, `ok !== true` holds, and the branch always returns
--    401 invalid_session_token. A returning guest holding a valid session token
--    can therefore never resume a session; the browser has to fall back to
--    rescanning the QR code. This one is broken in production right now and is
--    not drift -- it has never worked.
--
-- The wrapper below is deliberately NOT granted to anon. app.verify_session_token
-- compares a presented token against a stored hash, so exposing it to the guest
-- role would hand an unauthenticated caller a token-guessing oracle. Only the
-- server route needs it, and that route holds the service key.

-- 1 - let the server open a table session.
grant execute on function public.open_table_session(text, smallint) to service_role;

-- 2 - put verify_session_token where PostgREST can see it.
create or replace function public.verify_session_token(p_session_id uuid, p_token text)
returns boolean
language sql
stable
as $$
  select app.verify_session_token(p_session_id, p_token);
$$;

comment on function public.verify_session_token(uuid, text) is
  'Thin wrapper over app.verify_session_token so /api/session can reach it: '
  'PostgREST exposes only the public schema. Service-role only on purpose - '
  'granting it to anon would expose a session-token guessing oracle.';

revoke all on function public.verify_session_token(uuid, text) from public, anon, authenticated;
grant execute on function public.verify_session_token(uuid, text) to service_role;
