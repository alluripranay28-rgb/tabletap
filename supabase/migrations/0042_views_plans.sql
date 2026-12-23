-- =====================================================================
-- 0042 — What the plan builder and override screens read
-- =====================================================================

-- ---------------------------------------------------------------------
-- Plans with what they grant and who is on them, because "can I edit this"
-- depends entirely on the second part.
-- ---------------------------------------------------------------------
create view v_plan_catalogue
with (security_invoker = true)
as
select
  p.id                as plan_id,
  p.code,
  p.name,
  p.description,
  p.price_monthly_paise,
  p.price_quarterly_paise,
  p.price_half_yearly_paise,
  p.price_annual_paise,
  p.price_lifetime_paise,
  p.setup_fee_paise,
  p.gst_rate_bp,
  p.trial_days,
  p.max_branches,
  p.max_tables,
  p.max_staff,
  p.max_menu_items,
  p.visibility,
  p.is_active,
  p.archived_at,
  p.sort_order,

  -- The number that decides whether the editor lets a price through.
  (select count(*) from subscriptions s
    where s.plan_id = p.id
      and s.status in ('trialing', 'active', 'past_due', 'grace', 'suspended')) as subscriptions,

  (select coalesce(array_agg(pf.feature_key order by pf.feature_key), '{}'::text[])
     from plan_features pf where pf.plan_id = p.id and pf.is_enabled)           as features,

  -- Monthly-equivalent, so plans priced on different periods can be compared
  -- at a glance. Annual divided by twelve, truncated like all money here.
  case
    when p.price_monthly_paise is not null then p.price_monthly_paise
    when p.price_annual_paise  is not null then (p.price_annual_paise / 12)
    when p.price_half_yearly_paise is not null then (p.price_half_yearly_paise / 6)
    when p.price_quarterly_paise is not null then (p.price_quarterly_paise / 3)
  end                                                                          as monthly_equivalent_paise

from plans p;

grant select on v_plan_catalogue to authenticated;

-- ---------------------------------------------------------------------
-- What one restaurant actually gets, feature by feature, resolved by the
-- same rule `app.restaurant_has_feature()` uses — core, then an unexpired
-- override, then the plan.
--
-- One row per restaurant per non-core feature, so the override screen can
-- show the answer *and* where it came from. A screen that worked this out
-- for itself would be a third copy of the rule.
-- ---------------------------------------------------------------------
create view v_restaurant_features
with (security_invoker = true)
as
select
  r.id                as restaurant_id,
  r.name              as restaurant_name,
  f.key               as feature_key,
  f.label             as feature_label,
  f.category          as feature_category,
  f.sort_order,

  coalesce(pf.is_enabled, false)                      as plan_grants,
  p.name                                              as plan_name,

  o.is_enabled                                        as override_enabled,
  o.reason                                            as override_reason,
  o.expires_at                                        as override_expires_at,
  o.quota                                             as override_quota,
  pa.full_name                                        as override_set_by,
  o.expires_at is not null and o.expires_at <= now()  as override_expired,

  -- The answer. An expired override is not an override.
  case
    when o.feature_key is not null and (o.expires_at is null or o.expires_at > now())
      then o.is_enabled
    when s.status is null then false          -- no live subscription: premium off
    else coalesce(pf.is_enabled, false)
  end                                                 as effective,

  case
    when o.feature_key is not null and (o.expires_at is null or o.expires_at > now())
      then 'override'
    when s.status is null then 'no_subscription'
    else 'plan'
  end                                                 as decided_by

from restaurants r
cross join feature_flags f
left join subscriptions s
       on s.restaurant_id = r.id
      and s.status in ('trialing', 'active', 'past_due', 'grace')
left join plans p on p.id = s.plan_id
left join plan_features pf on pf.plan_id = s.plan_id and pf.feature_key = f.key
left join restaurant_feature_overrides o
       on o.restaurant_id = r.id and o.feature_key = f.key
left join platform_admins pa on pa.id = o.set_by_admin_id
where not f.is_core;

grant select on v_restaurant_features to authenticated;

comment on view v_restaurant_features is
  'Requirement 60. Resolved by the same rule app.restaurant_has_feature()
   uses, and reports which layer decided — a screen that worked it out itself
   would be a third copy.';
