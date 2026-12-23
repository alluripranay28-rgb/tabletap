-- =====================================================================
-- 0053 — Recording a table's reading language
--
-- The guest's choice lives in their browser and works without this. This
-- is so the restaurant knows: a waiter walking up already speaking the
-- right language, and a printed bill that matches the screen the guest
-- ordered from.
--
-- An RPC rather than a server route, for the reason 0045 settled: a guest
-- holds a scoped JWT and talks to PostgREST directly, and every other
-- thing a guest can do — place_order, request_bill, create_service_request
-- — is a SECURITY DEFINER function that reads its own authority from
-- app.current_dining_session_id(). A tenth route in TypeScript doing what
-- nine functions do in SQL would be a second way to be a guest, and the
-- second way is the one that gets the check wrong.
--
-- The session id is never a parameter. If it were, the body of a request
-- could name any table in the country.
-- =====================================================================

create or replace function set_guest_locale(p_locale text)
returns void
language plpgsql
security definer
set search_path = public, app
as $$
declare
  v_session uuid;
begin
  v_session := app.current_dining_session_id();
  if v_session is null then
    raise exception 'no table session' using errcode = '42501';
  end if;

  if p_locale is null or p_locale !~ '^[a-z]{2}$' then
    raise exception 'not a language code' using errcode = '22023';
  end if;

  update dining_sessions
     set guest_locale = p_locale
   where id = v_session;
end;
$$;

revoke execute on function set_guest_locale(text) from public;
grant execute on function set_guest_locale(text) to anon, authenticated;

do $check$
declare
  v_granted boolean;
begin
  select has_function_privilege('anon', 'set_guest_locale(text)', 'EXECUTE') into v_granted;
  if not v_granted then
    raise exception 'a guest cannot record their language';
  end if;

  -- The session must come from the token, never the arguments.
  if exists (
    select 1 from pg_proc p
     where p.proname = 'set_guest_locale'
       and pg_get_function_identity_arguments(p.oid) ilike '%session%'
  ) then
    raise exception 'set_guest_locale takes a session id as an argument';
  end if;

  raise notice 'set_guest_locale: session from the token, language from the caller';
end
$check$;
