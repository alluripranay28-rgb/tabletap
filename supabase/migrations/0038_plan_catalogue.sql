-- =====================================================================
-- 0038 — The plan catalogue
--
-- These rows were in seed.sql, which is the wrong place for them: the seed
-- must never be applied to a production project, and `onboard_restaurant()`
-- refuses to run without a plan. A production database built from migrations
-- alone would have had an empty `plans` table and no way to take a customer.
--
-- Plans are platform catalogue data, not a tenant's, so they belong here.
-- Prices are a starting point an operator will change; the codes are what
-- `onboard_restaurant(..., p_plan_code => ...)` takes, so renaming one is a
-- breaking change for anything that quotes it.
--
-- Idempotent on `code`, so applying this over a project that already has the
-- seed's rows changes nothing.
-- =====================================================================

-- --- plans ------------------------------------------------------------
insert into plans (id, code, name, description, price_monthly_paise, price_annual_paise,
                   setup_fee_paise, trial_days, max_branches, max_tables, max_staff,
                   max_menu_items, visibility, sort_order) values
  ('11111111-0000-0000-0000-000000000001', 'starter',  'Starter',
   'Single outlet, QR ordering, kitchen and billing',
   99900, 999000, 0, 14, 1, 20, 10, 150, 'public', 10),
  ('11111111-0000-0000-0000-000000000002', 'growth',   'Growth',
   'Adds voice alerts, printing, reservations, WhatsApp and reviews',
   249900, 2499000, 500000, 14, 2, 60, 40, 500, 'public', 20),
  ('11111111-0000-0000-0000-000000000003', 'chain',    'Chain',
   'Multi-branch, inventory, CRM and advanced analytics',
   599900, 5999000, 1000000, 7, 10, 300, 200, null, 'public', 30)
on conflict (code) do nothing;

insert into plan_features (plan_id, feature_key, is_enabled)
select '11111111-0000-0000-0000-000000000001', key, true from feature_flags
 where key in ('custom_qr_branding','google_reviews')
on conflict (plan_id, feature_key) do nothing;

insert into plan_features (plan_id, feature_key, is_enabled)
select '11111111-0000-0000-0000-000000000002', key, true from feature_flags
 where key in ('custom_qr_branding','menu_themes','voice_notifications','reservations',
               'table_merge_split','manager_dashboard','thermal_printing','universal_printing',
               'whatsapp_automation','google_reviews','advanced_analytics')
on conflict (plan_id, feature_key) do nothing;

insert into plan_features (plan_id, feature_key, is_enabled)
select '11111111-0000-0000-0000-000000000003', key, true from feature_flags
 where not is_core
on conflict (plan_id, feature_key) do nothing;

