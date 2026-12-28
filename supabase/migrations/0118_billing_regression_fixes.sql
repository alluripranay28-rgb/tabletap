-- Restore service-role menu auto-image matching without widening public access.
-- The matcher already has authenticated EXECUTE and only reads active library
-- images; service_role is the server-side privileged menu import role.
grant execute on function app.match_dish_image(text, text) to service_role;

-- Keep audit events intact when parent deletion cascades to audited rows.
CREATE OR REPLACE FUNCTION app.audit_row()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'app'
AS $function$
declare
  v_prefix      text := coalesce(tg_argv[0], tg_table_name);
  v_action      text;
  v_old         jsonb;
  v_new         jsonb;
  v_changed     text[];
  v_restaurant  uuid;
  v_branch      uuid;
  v_entity_id   uuid;
  v_amount      bigint;
  v_session     uuid;
  v_staff       uuid := app.current_staff_id();
begin
  v_action := v_prefix || '.' || lower(tg_op);

  if tg_op = 'DELETE' then
    v_old := to_jsonb(old);
    v_new := null;
  elsif tg_op = 'INSERT' then
    v_old := null;
    v_new := to_jsonb(new);
  else
    v_old := to_jsonb(old);
    v_new := to_jsonb(new);
    select array_agg(key order by key) into v_changed
    from jsonb_each(v_new) n
    where n.value is distinct from (v_old -> n.key);

    -- Nothing of substance changed (e.g. only updated_at moved): skip.
    if v_changed is null or v_changed = array['updated_at'] then
      return null;
    end if;
  end if;

  v_restaurant := nullif(coalesce(v_new, v_old) ->> 'restaurant_id', '')::uuid;
  v_branch     := nullif(coalesce(v_new, v_old) ->> 'branch_id', '')::uuid;
  v_entity_id  := nullif(coalesce(v_new, v_old) ->> 'id', '')::uuid;
  v_session    := nullif(coalesce(v_new, v_old) ->> 'session_id', '')::uuid;
  v_amount     := nullif(coalesce(
                    coalesce(v_new, v_old) ->> 'amount_paise',
                    coalesce(v_new, v_old) ->> 'total_paise'), '')::bigint;

  -- Cascading deletes can remove a parent before this AFTER trigger runs.
  -- Keep the original tenant/branch IDs in previous_value; nullable audit
  -- foreign keys cannot reference parents which have already disappeared.
  if tg_op = 'DELETE' then
    if v_restaurant is not null and not exists (
      select 1 from public.restaurants where id = v_restaurant
    ) then
      v_restaurant := null;
    end if;
    if v_branch is not null and not exists (
      select 1 from public.branches where id = v_branch
    ) then
      v_branch := null;
    end if;
  end if;

  insert into public.audit_logs (
    restaurant_id, branch_id, actor_kind, actor_staff_id, actor_auth_user_id,
    action, entity_table, entity_id, session_id, amount_paise,
    previous_value, updated_value, changed_fields, reason
  ) values (
    v_restaurant, v_branch,
    case when v_staff is not null then 'staff'
         when app.is_platform_admin() then 'platform_admin'
         when app.current_dining_session_id() is not null then 'customer'
         else 'system' end,
    v_staff, auth.uid(),
    v_action, tg_table_name, v_entity_id, v_session, v_amount,
    v_old, v_new, v_changed,
    coalesce(
      coalesce(v_new, v_old) ->> 'reason',
      coalesce(v_new, v_old) ->> 'cancel_reason',
      coalesce(v_new, v_old) ->> 'void_reason',
      coalesce(v_new, v_old) ->> 'rejection_reason',
      -- Why the restaurant stopped taking orders is exactly the kind of
      -- thing module 70 wants on the record.
      coalesce(v_new, v_old) ->> 'ordering_paused_reason')
  );

  return null;
end;
$function$;
