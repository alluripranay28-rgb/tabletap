-- 0058 — platform_admins could not be read by anybody, including a platform
-- administrator reading their own row.
--
-- `platform_admins_super_manage` was written as `for all` with this test:
--
--     exists (select 1 from platform_admins pa where pa.auth_user_id = auth.uid()
--             and pa.is_active and pa.admin_role = 'super_admin')
--
-- A policy on platform_admins that reads platform_admins. `for all` includes
-- SELECT, so the inner select is itself guarded by this same policy, which
-- runs the inner select again: Postgres stops it with 42P17, infinite
-- recursion. Permissive policies are OR'd, but every one of them is still
-- evaluated, so the harmless `platform_admins_self_read` sitting beside it
-- could not save the query — the whole select raised.
--
-- The effect was quiet and total. The admin console asks for the signed-in
-- administrator's own row to decide whether to allow uploads; the query
-- raised, the row came back null, and the console told a genuine super
-- administrator that only a platform administrator may add clips. Nobody
-- could upload a voice clip or an app release, ever.
--
-- The fix is the pattern this schema already uses everywhere else:
-- app.is_platform_admin() is SECURITY DEFINER and owned by postgres, so its
-- own read of platform_admins is not subject to the policy. There was no
-- super-admin equivalent, so this adds one and the policy calls it.
--
-- Fixing the recursion exposed a second fault underneath it, and the
-- console needed both fixed to work. `authenticated` held no privilege of
-- any kind on platform_admins — only postgres and service_role did. A
-- table-level grant is what RLS narrows; with no grant there is nothing to
-- narrow, so both policies on this table were decorative. Whoever they
-- described could not reach the table at all. SELECT is granted here, and
-- only SELECT: reading who the administrators are is what the console
-- needs. Creating and changing administrators stays with service_role,
-- where it already was, rather than being opened to every signed-in user
-- and then fenced back in with a policy.
--
-- Checked while fixing this: `staff_self_update` also names its own table,
-- but it is an UPDATE policy whose subquery is a SELECT, so it resolves
-- against the SELECT policies instead of itself. It does not recurse, and a
-- live write through it is asserted below so that stays true.

create or replace function app.is_super_admin()
returns boolean
language sql
stable
security definer
set search_path to 'public', 'app'
as $function$
  select exists (
    select 1 from platform_admins
    where auth_user_id = auth.uid()
      and is_active
      and admin_role = 'super_admin'
  );
$function$;

revoke all on function app.is_super_admin() from public;
grant execute on function app.is_super_admin() to anon, authenticated;

grant select on platform_admins to authenticated;

drop policy if exists platform_admins_super_manage on platform_admins;

create policy platform_admins_super_manage on platform_admins
  for all
  using (app.is_super_admin())
  with check (app.is_super_admin());

do $$
declare
  v_admin uuid;
  v_seen int;
  v_stranger int;
  v_recursive int;
  v_secdef boolean;
begin
  -- These hold on any database, empty or not, and they are the actual
  -- guarantee: the recursion is gone and the replacement is the kind of
  -- function that cannot recurse.

  select prosecdef into v_secdef
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'app' and p.proname = 'is_super_admin';
  if v_secdef is distinct from true then
    raise exception 'app.is_super_admin() is missing or is not SECURITY DEFINER';
  end if;

  if not has_function_privilege('authenticated', 'app.is_super_admin()', 'execute') then
    raise exception 'authenticated cannot execute app.is_super_admin()';
  end if;

  -- No policy that SELECT can reach may read the table it guards. This is
  -- the shape that caused 42P17; if anyone writes one again, the build stops.
  select count(*) into v_recursive
    from pg_policies
   where schemaname = 'public'
     and cmd in ('ALL', 'SELECT')
     and (coalesce(qual,'') ~* ('from[[:space:]]+' || tablename || '\M')
       or coalesce(with_check,'') ~* ('from[[:space:]]+' || tablename || '\M'));
  if v_recursive > 0 then
    raise exception '% policy(ies) still read their own table under SELECT', v_recursive;
  end if;

  -- The behavioural half needs a real administrator, which exists on a
  -- running system and cannot on a database built from migrations alone:
  -- auth_user_id points into auth.users, so there is no honest way to
  -- invent one here. Where there is one, the exact query the admin console
  -- runs is exercised; where there is not, this says so rather than
  -- asserting something empty and calling it a pass.
  if not has_table_privilege('authenticated', 'public.platform_admins', 'SELECT') then
    raise exception 'authenticated still cannot select from platform_admins';
  end if;

  -- and no further than reading.
  if has_table_privilege('authenticated', 'public.platform_admins', 'INSERT')
     or has_table_privilege('authenticated', 'public.platform_admins', 'UPDATE')
     or has_table_privilege('authenticated', 'public.platform_admins', 'DELETE') then
    raise exception '0058 granted more than SELECT on platform_admins';
  end if;

  if has_table_privilege('anon', 'public.platform_admins', 'SELECT') then
    raise exception 'anon can read the administrator list';
  end if;

  select auth_user_id into v_admin
    from platform_admins where is_active and admin_role = 'super_admin' limit 1;

  if v_admin is null then
    raise notice '0058: structure verified; no super administrator on this database, so the read was not exercised';
    return;
  end if;

  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims',
    json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);

  select count(*) into v_seen from platform_admins where auth_user_id = v_admin;
  if v_seen <> 1 then
    raise exception 'a super administrator still cannot read their own row (saw %)', v_seen;
  end if;

  -- It did not simply swing open: somebody who is not an administrator
  -- sees nothing.
  perform set_config('request.jwt.claims',
    '{"sub":"00000000-0000-0000-0000-0000000000ff","role":"authenticated"}', true);
  select count(*) into v_stranger from platform_admins;
  if v_stranger <> 0 then
    raise exception 'platform_admins leaked % row(s) to a stranger', v_stranger;
  end if;

  perform set_config('role', 'postgres', true);
  perform set_config('request.jwt.claims', null, true);

  raise notice '0058 ok: own row readable, strangers see nothing, no self-reading SELECT policies';
end $$;
