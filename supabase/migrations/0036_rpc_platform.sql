-- =====================================================================
-- 0036 — Onboarding and subscription administration (55, 57, 59)
--
-- Creating a restaurant is six inserts that have to happen together or not at
-- all: the restaurant, its first branch, the owner's staff row, the
-- subscription, the UPI placeholder and the default service request types.
-- Half a restaurant is worse than none — it can be signed into, and nothing
-- works.
--
-- The owner's auth user is NOT created here. SQL cannot make one, and this
-- function deliberately does not pretend to: it takes an auth_user_id the
-- caller has already created through the Auth API and links it. A restaurant
-- can also be created with none, which leaves an owner row nobody can sign
-- in as until it is linked — useful when the platform is setting up ahead of
-- the owner choosing a password.
-- =====================================================================

create or replace function onboard_restaurant(
  p_name            text,
  p_slug            text,
  p_owner_name      text,
  p_owner_email     text,
  p_plan_code       text,
  p_branch_name     text default 'Main',
  p_owner_auth_id   uuid default null,
  p_billing_period  text default 'monthly',
  p_owner_phone     text default null,
  p_city            text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, app
as $$
declare
  v_restaurant uuid;
  v_branch     uuid;
  v_staff      uuid;
  v_plan       record;
  v_slug       text := lower(trim(coalesce(p_slug, '')));
begin
  if not app.is_platform_admin() then
    raise exception 'only the platform may onboard a restaurant'
      using errcode = 'insufficient_privilege';
  end if;

  if v_slug !~ '^[a-z0-9](?:[a-z0-9-]{1,48}[a-z0-9])$' then
    raise exception 'the slug becomes part of every QR code URL, so it must be lowercase letters, numbers and hyphens'
      using errcode = 'invalid_parameter_value', hint = 'bad_slug';
  end if;
  if exists (select 1 from restaurants where slug = v_slug) then
    return jsonb_build_object('created', false, 'reason', 'slug_taken',
                              'message', format('The address %s is already in use.', v_slug));
  end if;
  if p_billing_period not in ('monthly','quarterly','half_yearly','annual','lifetime','complimentary') then
    raise exception 'unknown billing period %', p_billing_period
      using errcode = 'invalid_parameter_value';
  end if;

  select * into v_plan from plans where code = p_plan_code and is_active;
  if not found then
    raise exception 'no active plan with code %', p_plan_code
      using errcode = 'no_data_found', hint = 'bad_plan';
  end if;

  insert into restaurants (name, slug, owner_name, contact_email, contact_phone)
  values (trim(p_name), v_slug, trim(p_owner_name), lower(trim(p_owner_email)),
          nullif(trim(coalesce(p_owner_phone, '')), ''))
  returning id into v_restaurant;

  -- A branch always exists, even for a single outlet: every table, order and
  -- invoice is branch-scoped, so a restaurant without one has nowhere to put
  -- anything.
  -- `code` is not decoration: it prefixes invoice numbers and appears in QR
  -- payloads, so it has to exist from the first minute and be short.
  insert into branches (restaurant_id, name, code, city, is_primary, is_active)
  values (v_restaurant, coalesce(nullif(trim(p_branch_name), ''), 'Main'),
          upper(substring(regexp_replace(
            coalesce(nullif(trim(p_branch_name), ''), 'Main'), '[^a-zA-Z0-9]', '', 'g')
            from 1 for 6)),
          nullif(trim(coalesce(p_city, '')), ''), true, true)
  returning id into v_branch;

  -- The owner is branchless on purpose: an owner belongs to the restaurant,
  -- not to one of its outlets, and app.tenant_scope() reads a null branch_id
  -- as "all of them".
  insert into staff (restaurant_id, branch_id, auth_user_id, role, full_name, email, phone)
  values (v_restaurant, null, p_owner_auth_id, 'owner', trim(p_owner_name),
          lower(trim(p_owner_email)), nullif(trim(coalesce(p_owner_phone, '')), ''))
  returning id into v_staff;

  insert into subscriptions (restaurant_id, plan_id, status, billing_period,
                             trial_ends_at, current_period_start, current_period_end)
  values (v_restaurant, v_plan.id,
          (case when v_plan.trial_days > 0 then 'trialing' else 'active' end)::app.subscription_status,
          p_billing_period,
          case when v_plan.trial_days > 0
               then now() + make_interval(days => v_plan.trial_days) end,
          now(),
          case
            when p_billing_period in ('lifetime', 'complimentary') then null
            when v_plan.trial_days > 0 then null
            else now() + case p_billing_period
              when 'monthly'     then interval '1 month'
              when 'quarterly'   then interval '3 months'
              when 'half_yearly' then interval '6 months'
              when 'annual'      then interval '1 year'
            end
          end);

  -- The things a guest can ask for. Without these the service request button
  -- has nothing behind it, and a new restaurant would look broken on day one.
  insert into service_request_types (restaurant_id, branch_id, key, label, icon, priority,
                                     reminder_after_seconds, escalate_after_seconds)
  select v_restaurant, v_branch, t.key, t.label, t.icon, t.priority, t.remind, t.escalate
  from (values
    ('water',      'Water',            'droplet',   2,  90, 300),
    ('waiter',     'Call the waiter',  'bell',      2,  90, 300),
    ('cutlery',    'Cutlery',          'utensils',  3, 120, 420),
    ('napkins',    'Napkins',          'square',    3, 120, 420),
    ('clean',      'Clean the table',  'sparkles',  3, 180, 600),
    ('assistance', 'Something else',   'help',      2,  90, 300)
  ) as t(key, label, icon, priority, remind, escalate);

  insert into audit_logs (restaurant_id, actor_kind, action, entity_table, entity_id,
                          updated_value)
  values (v_restaurant, 'platform_admin', 'restaurant.onboarded', 'restaurants', v_restaurant,
          jsonb_build_object('slug', v_slug, 'plan', p_plan_code,
                             'billing_period', p_billing_period));

  return jsonb_build_object(
    'created', true,
    'restaurant_id', v_restaurant,
    'branch_id', v_branch,
    'owner_staff_id', v_staff,
    'needs_auth_user', p_owner_auth_id is null,
    'trial_days', v_plan.trial_days);
end;
$$;

comment on function onboard_restaurant is
  'Requirement 55. Every insert in one transaction: half a restaurant can be
   signed into and does not work. The owner auth user is created through the
   Auth API by the caller, not here.';

-- ---------------------------------------------------------------------
-- link_owner_login — attach an auth user to a staff row created without one.
-- ---------------------------------------------------------------------
create or replace function link_staff_login(p_staff_id uuid, p_auth_user_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, app
as $$
declare v_existing uuid;
begin
  if not app.is_platform_admin() then
    raise exception 'only the platform may link a login'
      using errcode = 'insufficient_privilege';
  end if;

  select id into v_existing from staff where auth_user_id = p_auth_user_id;
  if v_existing is not null and v_existing <> p_staff_id then
    raise exception 'that login already belongs to another staff member'
      using errcode = 'unique_violation', hint = 'taken';
  end if;

  update staff set auth_user_id = p_auth_user_id where id = p_staff_id;
  if not found then
    raise exception 'no such staff member' using errcode = 'no_data_found';
  end if;

  return jsonb_build_object('staff_id', p_staff_id, 'linked', true);
end;
$$;

-- ---------------------------------------------------------------------
-- set_restaurant_suspended — the platform's stop button (requirement 43's
-- counterpart at the platform level, and 59's manual override).
--
-- Suspending the restaurant rather than the subscription, because the two
-- are different: a subscription lapses on its own, while this is a decision
-- someone made, and the reason belongs on the record.
-- ---------------------------------------------------------------------
create or replace function set_restaurant_suspended(
  p_restaurant_id uuid,
  p_suspended     boolean,
  p_reason        text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, app
as $$
declare r record;
begin
  if not app.is_platform_admin() then
    raise exception 'only the platform may suspend a restaurant'
      using errcode = 'insufficient_privilege';
  end if;
  if p_suspended and nullif(trim(coalesce(p_reason, '')), '') is null then
    raise exception 'say why — the owner will ask, and so will support'
      using errcode = 'invalid_parameter_value', hint = 'no_reason';
  end if;

  select * into r from restaurants where id = p_restaurant_id for update;
  if not found then
    raise exception 'no such restaurant' using errcode = 'no_data_found';
  end if;

  update restaurants
     set is_active = not p_suspended,
         suspended_at = case when p_suspended then now() else null end,
         suspension_reason = case when p_suspended then trim(p_reason) else null end
   where id = p_restaurant_id;

  insert into audit_logs (restaurant_id, actor_kind, action, entity_table, entity_id,
                          previous_value, updated_value, reason)
  values (p_restaurant_id, 'platform_admin',
          case when p_suspended then 'restaurant.suspended' else 'restaurant.restored' end,
          'restaurants', p_restaurant_id,
          jsonb_build_object('is_active', r.is_active),
          jsonb_build_object('is_active', not p_suspended),
          nullif(trim(coalesce(p_reason, '')), ''));

  return jsonb_build_object('restaurant_id', p_restaurant_id, 'suspended', p_suspended);
end;
$$;

-- ---------------------------------------------------------------------
-- change_subscription_plan — a move between plans, or a negotiated price.
--
-- The new price applies from the next period, not this one: a restaurant that
-- has already been invoiced for the month should not have that invoice
-- change under it.
-- ---------------------------------------------------------------------
create or replace function change_subscription_plan(
  p_restaurant_id    uuid,
  p_plan_code        text,
  p_billing_period   text default null,
  p_negotiated_paise bigint default null,
  p_reason           text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, app
as $$
declare
  sub    record;
  v_plan record;
begin
  if not app.is_platform_admin() then
    raise exception 'only the platform may change a plan'
      using errcode = 'insufficient_privilege';
  end if;

  select * into v_plan from plans where code = p_plan_code and is_active;
  if not found then
    raise exception 'no active plan with code %', p_plan_code using errcode = 'no_data_found';
  end if;

  select * into sub from subscriptions
   where restaurant_id = p_restaurant_id
     and status in ('trialing', 'active', 'past_due', 'grace', 'suspended')
   order by created_at desc limit 1
   for update;
  if not found then
    raise exception 'that restaurant has no live subscription' using errcode = 'no_data_found';
  end if;

  update subscriptions
     set plan_id = v_plan.id,
         billing_period = coalesce(p_billing_period, billing_period),
         negotiated_price_paise = p_negotiated_paise,
         notes = coalesce(nullif(trim(coalesce(p_reason, '')), ''), notes)
   where id = sub.id;

  -- The table carries typed from/to columns for exactly this, so the move is
  -- queryable rather than buried in a jsonb blob.
  insert into subscription_events (restaurant_id, subscription_id, event_type,
                                   from_plan_id, to_plan_id, reason)
  values (p_restaurant_id, sub.id, 'plan_changed',
          sub.plan_id, v_plan.id, nullif(trim(coalesce(p_reason, '')), ''));

  return jsonb_build_object(
    'subscription_id', sub.id, 'plan', p_plan_code,
    'applies_from', sub.current_period_end,
    'note', 'The current period keeps the price it was invoiced at.');
end;
$$;

revoke all on function onboard_restaurant(text, text, text, text, text, text, uuid, text, text, text) from public;
revoke all on function link_staff_login(uuid, uuid) from public;
revoke all on function set_restaurant_suspended(uuid, boolean, text) from public;
revoke all on function change_subscription_plan(uuid, text, text, bigint, text) from public;
grant execute on function onboard_restaurant(text, text, text, text, text, text, uuid, text, text, text) to authenticated;
grant execute on function link_staff_login(uuid, uuid) to authenticated;
grant execute on function set_restaurant_suspended(uuid, boolean, text) to authenticated;
grant execute on function change_subscription_plan(uuid, text, text, bigint, text) to authenticated;
