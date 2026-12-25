-- =====================================================================
-- seed.sql — development data.
--
-- Applied by `supabase db reset`. NOT a migration: nothing here should ever
-- reach a production project. UUIDs are fixed so tests and the UI can refer
-- to known rows.
-- =====================================================================

-- --- a guard, because nothing else stops this ------------------------
--
-- The header says this file must never reach production. Nothing enforced
-- that, so this does: if the database already holds a restaurant that is not
-- this seed's own, stop rather than inventing staff and a dinner service in
-- somebody's live project.
do $$
begin
  if exists (select 1 from restaurants
              where id <> '22222222-0000-0000-0000-000000000001') then
    raise exception
      'seed.sql refuses to run: this database already has restaurants. It is development data and would corrupt a real project.';
  end if;
end;
$$;

-- --- plans ------------------------------------------------------------
--
-- The catalogue itself now arrives with migration 0038, because
-- onboard_restaurant() needs a plan and a production database is built from
-- migrations alone. Nothing to insert here.

-- --- restaurant -------------------------------------------------------
insert into restaurants (id, name, legal_name, slug, owner_name, contact_phone, contact_email,
                         gstin, brand_primary, brand_accent, menu_theme_key, welcome_message,
                         default_locale, tagline)
values ('22222222-0000-0000-0000-000000000001', 'Spice Garden',
        'Spice Garden Hospitality Pvt Ltd', 'spice-garden',
        'Ramesh Iyer', '+919876543210', 'owner@spicegarden.example',
        '29ABCDE1234F1Z5', '#7c2d12', '#f59e0b', 'classic',
        'Welcome to Spice Garden. Scan, order, and we will bring it over.', 'en',
        'North Indian kitchen and tandoor');

insert into branches (id, restaurant_id, name, code, is_primary, address_line1, city, state,
                      postal_code, phone, latitude, longitude, geofence_radius_m,
                      gstin, prices_include_tax, default_tax_rate_bp, google_review_url,
                      google_review_enabled, operating_hours)
values ('33333333-0000-0000-0000-000000000001', '22222222-0000-0000-0000-000000000001',
        'Indiranagar', 'IND', true, '100 Feet Road, Indiranagar', 'Bengaluru', 'Karnataka',
        '560038', '+918040001234', 12.971599, 77.641220, 150,
        '29ABCDE1234F1Z5', true, 500,
        'https://g.page/r/spice-garden-indiranagar/review', true,
        -- Every day 11:00 to 23:30. day 0 is Sunday, as in 0002.
        '[{"day":0,"open":"11:00","close":"23:30"},
          {"day":1,"open":"11:00","close":"23:30"},
          {"day":2,"open":"11:00","close":"23:30"},
          {"day":3,"open":"11:00","close":"23:30"},
          {"day":4,"open":"11:00","close":"23:30"},
          {"day":5,"open":"11:00","close":"23:30"},
          {"day":6,"open":"11:00","close":"23:30"}]'::jsonb);

insert into subscriptions (restaurant_id, plan_id, status, billing_period,
                           trial_ends_at, current_period_start, current_period_end)
values ('22222222-0000-0000-0000-000000000001', '11111111-0000-0000-0000-000000000002',
        'active', 'monthly', null, now() - interval '5 days', now() + interval '25 days');

insert into upi_configs (restaurant_id, branch_id, upi_vpa, payee_name, upi_enabled, cash_enabled)
values ('22222222-0000-0000-0000-000000000001', '33333333-0000-0000-0000-000000000001',
        'spicegarden@okhdfcbank', 'Spice Garden Hospitality', true, true);

insert into whatsapp_settings (restaurant_id, automation_enabled)
values ('22222222-0000-0000-0000-000000000001', false);

-- --- staff ------------------------------------------------------------
-- auth_user_id is left NULL here; `supabase db reset` cannot create auth
-- users, so the dev bootstrap script links them after sign-up.
insert into staff (id, restaurant_id, branch_id, role, full_name, phone, employee_code,
                   is_active, is_on_duty, max_discount_bp, max_discount_paise, max_refund_paise)
values
  ('44444444-0000-0000-0000-000000000001', '22222222-0000-0000-0000-000000000001', null,
   'owner',   'Ramesh Iyer',    '+919876543210', 'OWN-01', true, true,  null,  null,   null),
  ('44444444-0000-0000-0000-000000000002', '22222222-0000-0000-0000-000000000001',
   '33333333-0000-0000-0000-000000000001',
   'manager', 'Priya Nair',     '+919876543211', 'MGR-01', true, true,  1500, 200000, 500000),
  ('44444444-0000-0000-0000-000000000003', '22222222-0000-0000-0000-000000000001',
   '33333333-0000-0000-0000-000000000001',
   'cashier', 'Anil Kumar',     '+919876543212', 'CSH-01', true, true,   500,  50000,  50000),
  ('44444444-0000-0000-0000-000000000004', '22222222-0000-0000-0000-000000000001',
   '33333333-0000-0000-0000-000000000001',
   'kitchen', 'Chef Vikram',    '+919876543213', 'KIT-01', true, true,  null,  null,   null),
  ('44444444-0000-0000-0000-000000000005', '22222222-0000-0000-0000-000000000001',
   '33333333-0000-0000-0000-000000000001',
   'waiter',  'Suresh Babu',    '+919876543214', 'WTR-01', true, true,  null,  null,   null),
  ('44444444-0000-0000-0000-000000000006', '22222222-0000-0000-0000-000000000001',
   '33333333-0000-0000-0000-000000000001',
   'waiter',  'Lakshmi Devi',   '+919876543215', 'WTR-02', true, false, null,  null,   null),
  ('44444444-0000-0000-0000-000000000007', '22222222-0000-0000-0000-000000000001',
   '33333333-0000-0000-0000-000000000001',
   'waiter',  'Fatima Sheikh',  '+919876543216', 'WTR-03', true, true,  null,  null,   null);

-- Put the on-duty staff on duty properly: staff.is_on_duty is a denormalised
-- read of staff_duty_sessions, and seeding one without the other would make
-- the flag lie and leave set_duty_status with no session to close.
with opened as (
  insert into staff_duty_sessions (restaurant_id, branch_id, staff_id, started_at, opening_note)
  select s.restaurant_id,
         coalesce(s.branch_id, '33333333-0000-0000-0000-000000000001'),
         s.id, now() - interval '2 hours', 'seeded shift'
  from staff s
  where s.restaurant_id = '22222222-0000-0000-0000-000000000001' and s.is_on_duty
  returning id, staff_id
)
update staff st
   set duty_started_at = now() - interval '2 hours',
       current_duty_session_id = opened.id
from opened
where st.id = opened.staff_id;

-- --- kitchen stations --------------------------------------------------
insert into kitchen_stations (id, restaurant_id, branch_id, name, code, sort_order) values
  ('55555555-0000-0000-0000-000000000001', '22222222-0000-0000-0000-000000000001',
   '33333333-0000-0000-0000-000000000001', 'Tandoor',    'TAN', 10),
  ('55555555-0000-0000-0000-000000000002', '22222222-0000-0000-0000-000000000001',
   '33333333-0000-0000-0000-000000000001', 'Main Kitchen','MAIN', 20),
  ('55555555-0000-0000-0000-000000000003', '22222222-0000-0000-0000-000000000001',
   '33333333-0000-0000-0000-000000000001', 'Beverages',  'BEV', 30);

-- --- tables and QR codes ------------------------------------------------
insert into restaurant_tables (id, restaurant_id, branch_id, label, zone, seats, pos_x, pos_y,
                               default_waiter_id, sort_order)
select
  ('66666666-0000-0000-0000-00000000000' || n)::uuid,
  '22222222-0000-0000-0000-000000000001',
  '33333333-0000-0000-0000-000000000001',
  n::text,
  case when n <= 4 then 'AC Hall' else 'Garden' end,
  case when n % 3 = 0 then 6 else 4 end,
  -- The floor plan space is 0..1000 on both axes (see 0073): abstract
  -- units, not pixels, so the plan reads the same on a phone and a monitor.
  -- These were 40..400, which predated the space being defined at all and
  -- put all eight tables in its top-left eighth.
  ((n - 1) % 4) * 180 + 180,
  case when n <= 4 then 280 else 680 end,
  (case when n <= 4 then '44444444-0000-0000-0000-000000000005'
        else '44444444-0000-0000-0000-000000000006' end)::uuid,
  n * 10
from generate_series(1, 8) as n;

insert into table_qr_codes (restaurant_id, branch_id, table_id, public_code, template_key,
                            custom_caption, generated_by)
select t.restaurant_id, t.branch_id, t.id,
       'SG' || lpad(t.label, 3, '0') || 'IND',
       'standee_a5',
       'Scan to order · Table ' || t.label,
       '44444444-0000-0000-0000-000000000001'
from restaurant_tables t
where t.restaurant_id = '22222222-0000-0000-0000-000000000001';

-- --- service request types ----------------------------------------------
insert into service_request_types (restaurant_id, branch_id, key, label, label_translations,
                                   icon, priority, reminder_after_seconds, escalate_after_seconds,
                                   sort_order)
values
  ('22222222-0000-0000-0000-000000000001', '33333333-0000-0000-0000-000000000001',
   'water', 'Drinking water', '{"hi":"पीने का पानी","te":"తాగు నీరు"}', 'droplet', 2,  90, 300, 10),
  ('22222222-0000-0000-0000-000000000001', '33333333-0000-0000-0000-000000000001',
   'plates', 'Extra plates', '{"hi":"अतिरिक्त प्लेट","te":"అదనపు ప్లేట్లు"}', 'utensils', 2, 90, 300, 20),
  ('22222222-0000-0000-0000-000000000001', '33333333-0000-0000-0000-000000000001',
   'tissues', 'Tissues', '{"hi":"टिशू","te":"టిష్యూలు"}', 'square', 3, 120, 420, 30),
  ('22222222-0000-0000-0000-000000000001', '33333333-0000-0000-0000-000000000001',
   'assistance', 'Call the waiter', '{"hi":"वेटर बुलाएं","te":"వెయిటర్‌ను పిలవండి"}', 'bell', 1, 60, 180, 40);

-- --- voice notifications --------------------------------------------------
insert into voice_notification_configs (restaurant_id, branch_id, event_key, target_role,
                                         message_template, language, voice_gender, repeat_count)
values
  ('22222222-0000-0000-0000-000000000001', '33333333-0000-0000-0000-000000000001',
   'order.placed', 'kitchen', 'New order for table {{table_number}}, {{item_count}} items', 'en', 'female', 2),
  ('22222222-0000-0000-0000-000000000001', '33333333-0000-0000-0000-000000000001',
   'order.additional', 'kitchen', 'Additional order for table {{table_number}}', 'en', 'female', 2),
  ('22222222-0000-0000-0000-000000000001', '33333333-0000-0000-0000-000000000001',
   'item.ready', 'waiter', '{{waiter_name}}, {{food_item}} is ready for table {{table_number}}', 'en', 'male', 2),
  ('22222222-0000-0000-0000-000000000001', '33333333-0000-0000-0000-000000000001',
   'service.requested', 'waiter', 'Table {{table_number}} needs {{request_type}}', 'en', 'male', 2),
  ('22222222-0000-0000-0000-000000000001', '33333333-0000-0000-0000-000000000001',
   'bill.requested', 'cashier', 'Bill requested for table {{table_number}}', 'en', 'female', 1),
  ('22222222-0000-0000-0000-000000000001', '33333333-0000-0000-0000-000000000001',
   'payment.verify_upi', 'cashier',
   'Verify payment of {{bill_amount}} rupees for table {{table_number}}', 'en', 'female', 2);

-- --- menu -----------------------------------------------------------------
insert into menu_categories (id, restaurant_id, branch_id, name, description, sort_order) values
  ('77777777-0000-0000-0000-000000000001', '22222222-0000-0000-0000-000000000001',
   '33333333-0000-0000-0000-000000000001', 'Starters',   'Tandoori and fried',       10),
  ('77777777-0000-0000-0000-000000000002', '22222222-0000-0000-0000-000000000001',
   '33333333-0000-0000-0000-000000000001', 'Main Course','Curries and gravies',      20),
  ('77777777-0000-0000-0000-000000000003', '22222222-0000-0000-0000-000000000001',
   '33333333-0000-0000-0000-000000000001', 'Breads',     'From the tandoor',         30),
  ('77777777-0000-0000-0000-000000000004', '22222222-0000-0000-0000-000000000001',
   '33333333-0000-0000-0000-000000000001', 'Beverages',  'Hot and cold',             40);

update menu_categories set branch_id = '33333333-0000-0000-0000-000000000001'
 where restaurant_id = '22222222-0000-0000-0000-000000000001';

insert into kitchen_stations (restaurant_id, branch_id, name, code, category_ids, sort_order)
values ('22222222-0000-0000-0000-000000000001', '33333333-0000-0000-0000-000000000001',
        'Cold Station', 'COLD',
        array['77777777-0000-0000-0000-000000000004'::uuid], 40);

update kitchen_stations
   set category_ids = array['77777777-0000-0000-0000-000000000001'::uuid,
                            '77777777-0000-0000-0000-000000000003'::uuid]
 where id = '55555555-0000-0000-0000-000000000001';
update kitchen_stations
   set category_ids = array['77777777-0000-0000-0000-000000000002'::uuid]
 where id = '55555555-0000-0000-0000-000000000002';
update kitchen_stations
   set category_ids = array['77777777-0000-0000-0000-000000000004'::uuid]
 where id = '55555555-0000-0000-0000-000000000003';

insert into menu_items (id, restaurant_id, branch_id, category_id, name, short_description,
                        base_price_paise, diet, spice_level, prep_minutes, station_id,
                        is_recommended, is_bestseller, sort_order)
values
  ('88888888-0000-0000-0000-000000000001', '22222222-0000-0000-0000-000000000001',
   '33333333-0000-0000-0000-000000000001', '77777777-0000-0000-0000-000000000001',
   'Paneer Tikka', 'Char-grilled cottage cheese, mint chutney',
   32000, 'veg', 2, 18, '55555555-0000-0000-0000-000000000001', true, true, 10),
  ('88888888-0000-0000-0000-000000000002', '22222222-0000-0000-0000-000000000001',
   '33333333-0000-0000-0000-000000000001', '77777777-0000-0000-0000-000000000001',
   'Chicken 65', 'Spiced fried chicken, curry leaves',
   38000, 'non_veg', 4, 20, '55555555-0000-0000-0000-000000000002', false, true, 20),
  ('88888888-0000-0000-0000-000000000003', '22222222-0000-0000-0000-000000000001',
   '33333333-0000-0000-0000-000000000001', '77777777-0000-0000-0000-000000000002',
   'Dal Makhani', 'Black lentils, slow cooked overnight',
   28000, 'veg', 1, 15, '55555555-0000-0000-0000-000000000002', true, false, 10),
  ('88888888-0000-0000-0000-000000000004', '22222222-0000-0000-0000-000000000001',
   '33333333-0000-0000-0000-000000000001', '77777777-0000-0000-0000-000000000002',
   'Butter Chicken', 'Tomato and cashew gravy',
   42000, 'non_veg', 2, 22, '55555555-0000-0000-0000-000000000002', true, true, 20),
  ('88888888-0000-0000-0000-000000000005', '22222222-0000-0000-0000-000000000001',
   '33333333-0000-0000-0000-000000000001', '77777777-0000-0000-0000-000000000003',
   'Butter Naan', null,
   7000, 'veg', 0, 8, '55555555-0000-0000-0000-000000000001', false, true, 10),
  ('88888888-0000-0000-0000-000000000006', '22222222-0000-0000-0000-000000000001',
   '33333333-0000-0000-0000-000000000001', '77777777-0000-0000-0000-000000000004',
   'Masala Chai', null,
   60000 / 6, 'veg', 0, 5, '55555555-0000-0000-0000-000000000003', false, false, 10),
  ('88888888-0000-0000-0000-000000000007', '22222222-0000-0000-0000-000000000001',
   '33333333-0000-0000-0000-000000000001', '77777777-0000-0000-0000-000000000004',
   'Fresh Lime Soda', 'Sweet, salted or mixed',
   12000, 'veg', 0, 4, '55555555-0000-0000-0000-000000000003', false, false, 20);

insert into menu_item_variants (restaurant_id, item_id, name, price_paise, is_default, sort_order)
values
  ('22222222-0000-0000-0000-000000000001', '88888888-0000-0000-0000-000000000003', 'Half', 18000, false, 10),
  ('22222222-0000-0000-0000-000000000001', '88888888-0000-0000-0000-000000000003', 'Full', 28000, true,  20),
  ('22222222-0000-0000-0000-000000000001', '88888888-0000-0000-0000-000000000004', 'Half', 26000, false, 10),
  ('22222222-0000-0000-0000-000000000001', '88888888-0000-0000-0000-000000000004', 'Full', 42000, true,  20),
  ('22222222-0000-0000-0000-000000000001', '88888888-0000-0000-0000-000000000007', 'Sweet',  12000, true,  10),
  ('22222222-0000-0000-0000-000000000001', '88888888-0000-0000-0000-000000000007', 'Salted', 12000, false, 20);

insert into addon_groups (id, restaurant_id, name, min_select, max_select) values
  ('99999999-0000-0000-0000-000000000001', '22222222-0000-0000-0000-000000000001',
   'Extras', 0, 3);

insert into addons (restaurant_id, group_id, name, price_paise, sort_order) values
  ('22222222-0000-0000-0000-000000000001', '99999999-0000-0000-0000-000000000001', 'Extra butter',  3000, 10),
  ('22222222-0000-0000-0000-000000000001', '99999999-0000-0000-0000-000000000001', 'Extra cheese',  5000, 20),
  ('22222222-0000-0000-0000-000000000001', '99999999-0000-0000-0000-000000000001', 'Extra gravy',   4000, 30);

insert into menu_item_addon_groups (item_id, group_id)
select id, '99999999-0000-0000-0000-000000000001'
from menu_items
where restaurant_id = '22222222-0000-0000-0000-000000000001'
  and category_id in ('77777777-0000-0000-0000-000000000002',
                      '77777777-0000-0000-0000-000000000003');

-- --- an open shift so cash collection has somewhere to land ---------------
insert into shifts (restaurant_id, branch_id, shift_date, label, opened_by, opening_cash_paise)
values ('22222222-0000-0000-0000-000000000001', '33333333-0000-0000-0000-000000000001',
        current_date, 'Full day', '44444444-0000-0000-0000-000000000003', 500000);
