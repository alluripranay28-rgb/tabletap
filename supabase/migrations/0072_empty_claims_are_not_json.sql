-- 0072 — an empty claims setting is not a guest, and must not be an error.
--
-- app.current_dining_session_id() reads the guest's token like this:
--
--     current_setting('request.jwt.claims', true)::jsonb ->> 'dining_session_id'
--
-- The `true` means "return null if the setting does not exist". It does not
-- cover the setting EXISTING AND BEING EMPTY, which is what a direct
-- connection sees: Postgres hands back '', and ''::jsonb raises
--
--     invalid input syntax for type json
--     DETAIL: The input string ended unexpectedly.
--
-- Nothing notices through PostgREST, which always sets the claims. It bites
-- anybody connected directly — psql, a migration script, an admin tool, a
-- restore — and it bites them from inside audit_row(), on the way to writing
-- an audit entry. So a plain DELETE on an audited table fails with a JSON
-- error that names neither the table nor the cause. Found twice now while
-- cleaning up test rows over a direct connection, which is the one place a
-- schema's own tests never run.
--
-- An absent token and an empty one mean the same thing — nobody is holding a
-- guest session — so both should answer null rather than one of them raising.
create or replace function app.current_dining_session_id()
returns uuid
language sql
stable
set search_path to 'public', 'app'
as $function$
  select nullif(
    coalesce(
      nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'dining_session_id',
      ''
    ), ''
  )::uuid;
$function$;
