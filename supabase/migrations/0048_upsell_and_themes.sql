-- =====================================================================
-- 0048 — Suggestions before the order is placed, and a theme to show them in
--
-- TWO SOURCES, IN THIS ORDER
--
-- 1. What this restaurant's own guests actually ordered together. A
--    suggestion drawn from real baskets at this address beats any rule:
--    if everyone here takes a lassi with the biryani, that is a fact about
--    this kitchen, not a guess about Indian food.
-- 2. What the cart is missing, by course. A new restaurant has no history,
--    and a cold start that suggests nothing is a feature that does not
--    exist for its first month. The fallback reads the course from the
--    shared photo library (0046), which already classifies every dish it
--    knows as a starter, main, bread, rice, dessert, beverage or side — so
--    the taxonomy comes free and stays consistent across restaurants.
--
-- WHAT IT WILL NOT DO
--
-- Suggest something already in the cart; something unavailable or out of
-- stock; or more than the caller asked for. Two is the default because a
-- sheet between "review" and "place order" is a thing standing between a
-- guest and their dinner: two is an offer, six is an obstacle, and the
-- guest who feels hurried orders less, not more.
-- =====================================================================

alter table restaurants
  add column upsell_enabled boolean not null default true,
  add column upsell_max smallint not null default 2 check (upsell_max between 1 and 4);

comment on column restaurants.upsell_enabled is
  'Whether the guest sees suggestions before placing an order (module 6).';

create index if not exists order_items_item_session
  on order_items (item_id, session_id);

create or replace function suggest_upsell(
  p_session_id uuid,
  p_item_ids   uuid[],
  p_limit      smallint default null
)
returns table (
  id           uuid,
  name         text,
  description  text,
  price_paise  bigint,
  image_url    text,
  diet         text,
  reason       text
)
language plpgsql
stable
security definer
set search_path = public, app
as $$
declare
  v_restaurant uuid;
  v_branch     uuid;
  v_limit      smallint;
  v_enabled    boolean;
begin
  -- The session is the authorisation: a guest may ask for suggestions for
  -- their own table and no other. app.is_customer_of_session is the same
  -- check every guest policy makes.
  select ds.restaurant_id, ds.branch_id into v_restaurant, v_branch
    from dining_sessions ds
   where ds.id = p_session_id;

  if v_restaurant is null then
    return;
  end if;
  if not (app.is_customer_of_session(p_session_id) or app.staff_can('order.view')) then
    raise exception 'not your table';
  end if;

  select r.upsell_enabled, coalesce(p_limit, r.upsell_max)
    into v_enabled, v_limit
    from restaurants r where r.id = v_restaurant;

  if not v_enabled then
    return;
  end if;

  return query
  with cart as (
    select unnest(coalesce(p_item_ids, '{}'::uuid[])) as item_id
  ),
  -- What the cart already covers, so the fallback does not suggest a third
  -- bread to someone who has two.
  cart_courses as (
    select distinct di.course
      from cart c
      join menu_items mi on mi.id = c.item_id
      left join dish_images di on di.id = mi.dish_image_id
     where di.course is not null
  ),
  -- 1. Real baskets. Counted per session rather than per order, because a
  -- table that orders the naan ten minutes after the curry is still the
  -- same decision.
  together as (
    select oi2.item_id, count(distinct oi1.session_id)::int as pairs
      from order_items oi1
      join order_items oi2
        on oi2.session_id = oi1.session_id
       and oi2.item_id <> oi1.item_id
     where oi1.item_id in (select item_id from cart)
       and oi1.restaurant_id = v_restaurant
       and oi2.item_id not in (select item_id from cart)
     group by oi2.item_id
  ),
  candidate as (
    select mi.id, mi.name, mi.short_description, mi.base_price_paise,
           coalesce(nullif(mi.image_url, ''), di.image_url) as image_url,
           mi.diet,
           coalesce(t.pairs, 0) as pairs,
           di.course,
           mi.is_bestseller
      from menu_items mi
      left join dish_images di on di.id = mi.dish_image_id
      left join together t on t.item_id = mi.id
     where mi.restaurant_id = v_restaurant
       and (mi.branch_id is null or mi.branch_id = v_branch)
       and mi.is_available
       and mi.id not in (select item_id from cart)
  )
  select c.id, c.name, c.short_description, c.base_price_paise, c.image_url, c.diet,
         case
           when c.pairs > 0 then 'Often ordered with this'
           when c.course = 'beverage' then 'Something to drink'
           when c.course = 'bread'    then 'Goes with your curry'
           when c.course = 'rice'     then 'Goes with your curry'
           when c.course = 'dessert'  then 'To finish'
           when c.is_bestseller       then 'Popular here'
           else 'You might like'
         end as reason
    from candidate c
   order by
     c.pairs desc,
     -- A course the cart has none of is worth more than another of what it
     -- already has. Drinks first: the one thing almost every table wants
     -- and the one most often forgotten at the moment of ordering.
     case
       when c.course is null then 4
       when c.course in (select course from cart_courses) then 3
       when c.course = 'beverage' then 0
       when c.course in ('bread','rice') then 1
       when c.course = 'dessert' then 2
       else 3
     end,
     c.is_bestseller desc,
     c.base_price_paise desc
   limit greatest(v_limit, 1);
end;
$$;

comment on function suggest_upsell(uuid, uuid[], smallint) is
  'Up to N suggestions for a cart: co-ordered items first, then the course
   the cart is missing. Empty when the restaurant has turned it off.';

revoke all on function suggest_upsell(uuid, uuid[], smallint) from public;
grant execute on function suggest_upsell(uuid, uuid[], smallint) to anon, authenticated;

-- --- themes ------------------------------------------------------------
--
-- menu_theme_key has been on restaurants since 0002 with no vocabulary, so
-- it could hold anything and the guest app had nothing to switch on. The
-- five names below are the whole set; the colours and type live in the
-- shared package, because they are design tokens the browser needs and not
-- data anybody queries.
--
-- Each is a different reading of the same question — what should a guest
-- feel while choosing — rather than five palettes:
--   classic   warm neutral, deep red        full-service dining
--   quick     high-contrast red and amber   fast food, counter service
--   cafe      cream and sage, soft          cafes, bakeries, breakfast
--
--   thali     banana leaf and turmeric      traditional Indian, meals
--   midnight  near-black and gold           bars, fine dining, evenings
--   fresh     white and green               juice bars, salads, health
--
-- (0049 cuts this set to three. This file is left as it ran.)
alter table restaurants
  drop constraint if exists restaurants_menu_theme_key_check;

alter table restaurants
  add constraint restaurants_menu_theme_key_check
  check (menu_theme_key in ('classic','thali','quick','cafe','midnight','fresh'));

do $assert$
begin
  if not has_function_privilege('anon',
       'suggest_upsell(uuid,uuid[],smallint)', 'EXECUTE') then
    raise exception 'guests cannot ask for suggestions';
  end if;
end
$assert$;
