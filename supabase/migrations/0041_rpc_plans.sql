-- =====================================================================
-- 0041 — The plan builder (56) and per-restaurant feature overrides (60)
--
-- The mechanism for both already existed. `app.restaurant_has_feature()`
-- resolves core → override → plan grant → off, and
-- `restaurant_feature_overrides` has carried `expires_at` and `reason` since
-- 0003. What was missing was any way to write either without SQL.
--
-- The rule that shapes all of this: **a plan in use may not be edited into
-- something cheaper.** Prices and limits are what a restaurant agreed to.
-- Editing a plan's price changes what every restaurant on it will next be
-- billed, and tightening a limit can put one instantly over it — a plan with
-- max_tables lowered to 20 does not delete tables 21 to 40, it just makes the
-- restaurant's own floor plan refuse to load another. So:
--
--   * a plan with no subscriptions may be edited freely;
--   * a plan in use may have its name, description and visibility changed,
--     and its limits *raised*, but a price change or a tightened limit is
--     refused, with the count of who it would affect;
--   * retiring a plan hides it from new sales and leaves existing
--     subscriptions exactly as they are.
--
-- Moving a restaurant to different terms is `change_subscription_plan` (0036)
-- or a negotiated price, both of which are per-restaurant and visible. That
-- is the honest way to do it; editing the plan underneath everyone is not.
-- =====================================================================

create or replace function upsert_plan(
  p_code                   text,
  p_name                   text,
  p_price_monthly_paise    bigint default null,
  p_price_quarterly_paise  bigint default null,
  p_price_half_yearly_paise bigint default null,
  p_price_annual_paise     bigint default null,
  p_price_lifetime_paise   bigint default null,
  p_setup_fee_paise        bigint default 0,
  p_trial_days             integer default 0,
  p_max_branches           integer default null,
  p_max_tables             integer default null,
  p_max_staff              integer default null,
  p_max_menu_items         integer default null,
  p_description            text default null,
  p_visibility             text default 'public',
  p_sort_order             integer default 100
)
returns jsonb
language plpgsql
security definer
set search_path = public, app
as $$
declare
  existing   record;
  v_in_use   integer := 0;
  v_id       uuid;
  v_code     text := lower(trim(coalesce(p_code, '')));
begin
  if not app.is_platform_admin() then
    raise exception 'only the platform may change plans'
      using errcode = 'insufficient_privilege';
  end if;

  if v_code !~ '^[a-z][a-z0-9_]{1,30}$' then
    raise exception 'a plan code is lowercase letters, numbers and underscores — it is quoted in contracts and passed to onboarding, so it cannot contain spaces'
      using errcode = 'invalid_parameter_value', hint = 'bad_code';
  end if;
  if nullif(trim(coalesce(p_name, '')), '') is null then
    raise exception 'a plan needs a name a customer will recognise'
      using errcode = 'invalid_parameter_value', hint = 'no_name';
  end if;
  if p_visibility not in ('public', 'private', 'enterprise') then
    raise exception 'visibility is public, private or enterprise'
      using errcode = 'invalid_parameter_value';
  end if;
  if coalesce(p_price_monthly_paise, p_price_quarterly_paise, p_price_half_yearly_paise,
              p_price_annual_paise, p_price_lifetime_paise) is null then
    raise exception 'a plan with no price for any period cannot be billed, and the billing sweep would skip it silently'
      using errcode = 'invalid_parameter_value', hint = 'no_price';
  end if;

  select * into existing from plans where code = v_code;

  if found then
    select count(*) into v_in_use
    from subscriptions
    where plan_id = existing.id
      and status in ('trialing', 'active', 'past_due', 'grace', 'suspended');

    if v_in_use > 0 then
      -- A price change would alter what these restaurants are next invoiced,
      -- without anyone agreeing to it.
      if (p_price_monthly_paise     is distinct from existing.price_monthly_paise)
      or (p_price_quarterly_paise   is distinct from existing.price_quarterly_paise)
      or (p_price_half_yearly_paise is distinct from existing.price_half_yearly_paise)
      or (p_price_annual_paise      is distinct from existing.price_annual_paise)
      or (p_price_lifetime_paise    is distinct from existing.price_lifetime_paise)
      or (coalesce(p_setup_fee_paise, 0) is distinct from existing.setup_fee_paise)
      then
        return jsonb_build_object(
          'saved', false, 'blocked', 'price_change_in_use', 'subscriptions', v_in_use,
          'message', format(
            '%s restaurant(s) are on this plan. Changing its price would change what they are next billed. Make a new plan and move them, or set a negotiated price on each.',
            v_in_use));
      end if;

      -- A tightened limit does not remove anything; it makes the restaurant's
      -- own screens start refusing, which looks like a bug to them.
      -- Tightening is either a smaller number, or a number where there was
      -- none: null means unlimited here, so unlimited → 20 is the sharpest
      -- tightening there is.
      if (existing.max_branches   is not null and p_max_branches   is not null and p_max_branches   < existing.max_branches)
      or (existing.max_tables     is not null and p_max_tables     is not null and p_max_tables     < existing.max_tables)
      or (existing.max_staff      is not null and p_max_staff      is not null and p_max_staff      < existing.max_staff)
      or (existing.max_menu_items is not null and p_max_menu_items is not null and p_max_menu_items < existing.max_menu_items)
      or (existing.max_branches   is null and p_max_branches   is not null)
      or (existing.max_tables     is null and p_max_tables     is not null)
      or (existing.max_staff      is null and p_max_staff      is not null)
      or (existing.max_menu_items is null and p_max_menu_items is not null)
      then
        return jsonb_build_object(
          'saved', false, 'blocked', 'limit_tightened_in_use', 'subscriptions', v_in_use,
          'message', format(
            'Lowering a limit does not remove anything a restaurant already has — it makes their screens refuse the next one. %s restaurant(s) are on this plan.',
            v_in_use));
      end if;
    end if;

    update plans
       set name = trim(p_name),
           description = nullif(trim(coalesce(p_description, '')), ''),
           price_monthly_paise     = p_price_monthly_paise,
           price_quarterly_paise   = p_price_quarterly_paise,
           price_half_yearly_paise = p_price_half_yearly_paise,
           price_annual_paise      = p_price_annual_paise,
           price_lifetime_paise    = p_price_lifetime_paise,
           setup_fee_paise         = coalesce(p_setup_fee_paise, 0),
           trial_days              = coalesce(p_trial_days, 0),
           max_branches            = p_max_branches,
           max_tables              = p_max_tables,
           max_staff               = p_max_staff,
           max_menu_items          = p_max_menu_items,
           visibility              = p_visibility,
           sort_order              = coalesce(p_sort_order, 100)
     where id = existing.id
    returning id into v_id;

    return jsonb_build_object('saved', true, 'plan_id', v_id, 'created', false,
                              'subscriptions', v_in_use);
  end if;

  insert into plans (code, name, description, price_monthly_paise, price_quarterly_paise,
                     price_half_yearly_paise, price_annual_paise, price_lifetime_paise,
                     setup_fee_paise, trial_days, max_branches, max_tables, max_staff,
                     max_menu_items, visibility, sort_order)
  values (v_code, trim(p_name), nullif(trim(coalesce(p_description, '')), ''),
          p_price_monthly_paise, p_price_quarterly_paise, p_price_half_yearly_paise,
          p_price_annual_paise, p_price_lifetime_paise, coalesce(p_setup_fee_paise, 0),
          coalesce(p_trial_days, 0), p_max_branches, p_max_tables, p_max_staff,
          p_max_menu_items, p_visibility, coalesce(p_sort_order, 100))
  returning id into v_id;

  return jsonb_build_object('saved', true, 'plan_id', v_id, 'created', true,
                            'subscriptions', 0);
end;
$$;

-- ---------------------------------------------------------------------
-- Which features a plan grants.
-- ---------------------------------------------------------------------
create or replace function set_plan_feature(
  p_plan_code   text,
  p_feature_key text,
  p_enabled     boolean,
  p_quota       integer default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, app
as $$
declare
  v_plan   record;
  v_core   boolean;
  v_in_use integer;
begin
  if not app.is_platform_admin() then
    raise exception 'only the platform may change plans'
      using errcode = 'insufficient_privilege';
  end if;

  select * into v_plan from plans where code = p_plan_code;
  if not found then
    raise exception 'no plan with code %', p_plan_code using errcode = 'no_data_found';
  end if;

  select is_core into v_core from feature_flags where key = p_feature_key;
  if v_core is null then
    raise exception 'no feature called %', p_feature_key
      using errcode = 'no_data_found', hint = 'unknown_feature';
  end if;
  if v_core then
    -- app.restaurant_has_feature() returns true for a core feature before it
    -- ever looks at the plan, so a row here would be a lie on the screen.
    raise exception 'ordering, the kitchen screen and billing are never gated — % is core',
      p_feature_key
      using errcode = 'invalid_parameter_value', hint = 'core';
  end if;

  if not p_enabled then
    select count(*) into v_in_use from subscriptions
     where plan_id = v_plan.id and status in ('trialing', 'active', 'past_due', 'grace');
    if v_in_use > 0 then
      return jsonb_build_object(
        'saved', false, 'blocked', 'feature_removed_in_use', 'subscriptions', v_in_use,
        'message', format(
          'Taking a feature off a plan %s restaurant(s) are using turns it off for them at once. Use a per-restaurant override if this is about one of them.',
          v_in_use));
    end if;
  end if;

  insert into plan_features (plan_id, feature_key, is_enabled, quota)
  values (v_plan.id, p_feature_key, p_enabled, p_quota)
  on conflict (plan_id, feature_key) do update
    set is_enabled = excluded.is_enabled, quota = excluded.quota;

  return jsonb_build_object('saved', true, 'plan', p_plan_code, 'feature', p_feature_key,
                            'enabled', p_enabled);
end;
$$;

-- ---------------------------------------------------------------------
-- Retiring a plan. Not a delete: subscriptions reference it, and the history
-- of what someone was sold is worth keeping even after nobody is sold it.
-- ---------------------------------------------------------------------
create or replace function set_plan_active(p_plan_code text, p_active boolean)
returns jsonb
language plpgsql
security definer
set search_path = public, app
as $$
declare
  v_plan   record;
  v_in_use integer;
begin
  if not app.is_platform_admin() then
    raise exception 'only the platform may change plans'
      using errcode = 'insufficient_privilege';
  end if;

  select * into v_plan from plans where code = p_plan_code;
  if not found then
    raise exception 'no plan with code %', p_plan_code using errcode = 'no_data_found';
  end if;

  select count(*) into v_in_use from subscriptions
   where plan_id = v_plan.id and status in ('trialing', 'active', 'past_due', 'grace');

  update plans
     set is_active = p_active,
         archived_at = case when p_active then null else now() end
   where id = v_plan.id;

  return jsonb_build_object(
    'plan', p_plan_code, 'is_active', p_active, 'subscriptions', v_in_use,
    'note', case when not p_active and v_in_use > 0
      then format('%s restaurant(s) stay on it and keep everything it grants — it is only hidden from new sales.', v_in_use)
    end);
end;
$$;

-- ---------------------------------------------------------------------
-- Per-restaurant feature overrides (60).
--
-- This is the pressure valve the plan editor deliberately refuses to be: one
-- restaurant gets a feature their plan does not include, or loses one it
-- does, without touching what anyone else is sold.
--
-- `expires_at` is the part that matters. A trial of a premium feature should
-- end by itself, because an override granted "just for this month" and never
-- revisited is how a plan stops meaning anything.
-- ---------------------------------------------------------------------
create or replace function set_restaurant_feature(
  p_restaurant_id uuid,
  p_feature_key   text,
  p_enabled       boolean,
  p_reason        text,
  p_expires_at    timestamptz default null,
  p_quota         integer default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, app
as $$
declare
  v_admin_id uuid;
  v_core     boolean;
  v_plan_has boolean;
begin
  if not app.is_platform_admin() then
    raise exception 'only the platform may override a restaurant''s features'
      using errcode = 'insufficient_privilege';
  end if;
  select id into v_admin_id from platform_admins where auth_user_id = auth.uid();

  if not exists (select 1 from restaurants where id = p_restaurant_id) then
    raise exception 'no such restaurant' using errcode = 'no_data_found';
  end if;

  select is_core into v_core from feature_flags where key = p_feature_key;
  if v_core is null then
    raise exception 'no feature called %', p_feature_key
      using errcode = 'no_data_found', hint = 'unknown_feature';
  end if;
  if v_core then
    raise exception 'ordering, the kitchen screen and billing cannot be switched off for anyone'
      using errcode = 'invalid_parameter_value', hint = 'core';
  end if;

  -- An override is a deviation from what someone pays for, so the reason is
  -- not optional: in six months it is the only thing that explains why this
  -- restaurant behaves differently from its plan.
  if nullif(trim(coalesce(p_reason, '')), '') is null then
    raise exception 'say why — an override with no reason is indistinguishable from a mistake later'
      using errcode = 'invalid_parameter_value', hint = 'no_reason';
  end if;
  if p_expires_at is not null and p_expires_at <= now() then
    raise exception 'that expiry has already passed, so the override would do nothing'
      using errcode = 'invalid_parameter_value', hint = 'past_expiry';
  end if;

  insert into restaurant_feature_overrides (restaurant_id, feature_key, is_enabled, quota,
                                            reason, set_by_admin_id, expires_at)
  values (p_restaurant_id, p_feature_key, p_enabled, p_quota, trim(p_reason), v_admin_id,
          p_expires_at)
  on conflict (restaurant_id, feature_key) do update
    set is_enabled = excluded.is_enabled, quota = excluded.quota, reason = excluded.reason,
        set_by_admin_id = excluded.set_by_admin_id, expires_at = excluded.expires_at,
        created_at = now();

  -- Whether this actually changes anything depends on the plan, and saying so
  -- avoids an admin granting what was already granted and believing they
  -- fixed something.
  select coalesce(pf.is_enabled, false) into v_plan_has
  from subscriptions s
  left join plan_features pf on pf.plan_id = s.plan_id and pf.feature_key = p_feature_key
  where s.restaurant_id = p_restaurant_id
    and s.status in ('trialing', 'active', 'past_due', 'grace')
  limit 1;

  insert into audit_logs (restaurant_id, actor_kind, action, entity_table, entity_id,
                          updated_value, reason)
  values (p_restaurant_id, 'platform_admin', 'feature.overridden', 'restaurant_feature_overrides',
          p_restaurant_id,
          jsonb_build_object('feature', p_feature_key, 'enabled', p_enabled,
                             'expires_at', p_expires_at),
          trim(p_reason));

  return jsonb_build_object(
    'restaurant_id', p_restaurant_id, 'feature', p_feature_key, 'enabled', p_enabled,
    'expires_at', p_expires_at,
    'redundant', coalesce(v_plan_has, false) = p_enabled,
    'note', case when coalesce(v_plan_has, false) = p_enabled
      then 'Their plan already does this, so the override changes nothing today.' end);
end;
$$;

create or replace function clear_restaurant_feature(p_restaurant_id uuid, p_feature_key text)
returns jsonb
language plpgsql
security definer
set search_path = public, app
as $$
begin
  if not app.is_platform_admin() then
    raise exception 'only the platform may override a restaurant''s features'
      using errcode = 'insufficient_privilege';
  end if;

  delete from restaurant_feature_overrides
   where restaurant_id = p_restaurant_id and feature_key = p_feature_key;

  insert into audit_logs (restaurant_id, actor_kind, action, entity_table, entity_id,
                          updated_value)
  values (p_restaurant_id, 'platform_admin', 'feature.override_cleared',
          'restaurant_feature_overrides', p_restaurant_id,
          jsonb_build_object('feature', p_feature_key));

  return jsonb_build_object('restaurant_id', p_restaurant_id, 'feature', p_feature_key,
                            'cleared', true,
                            'note', 'Back to whatever their plan grants.');
end;
$$;

revoke all on function upsert_plan(text, text, bigint, bigint, bigint, bigint, bigint, bigint, integer, integer, integer, integer, integer, text, text, integer) from public;
revoke all on function set_plan_feature(text, text, boolean, integer) from public;
revoke all on function set_plan_active(text, boolean) from public;
revoke all on function set_restaurant_feature(uuid, text, boolean, text, timestamptz, integer) from public;
revoke all on function clear_restaurant_feature(uuid, text) from public;
grant execute on function upsert_plan(text, text, bigint, bigint, bigint, bigint, bigint, bigint, integer, integer, integer, integer, integer, text, text, integer) to authenticated;
grant execute on function set_plan_feature(text, text, boolean, integer) to authenticated;
grant execute on function set_plan_active(text, boolean) to authenticated;
grant execute on function set_restaurant_feature(uuid, text, boolean, text, timestamptz, integer) to authenticated;
grant execute on function clear_restaurant_feature(uuid, text) to authenticated;
