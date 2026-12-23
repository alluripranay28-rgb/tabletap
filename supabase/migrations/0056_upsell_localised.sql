-- =====================================================================
-- 0056 — The upsell speaks the guest's language
--
-- suggest_upsell returned an English sentence as `reason`: 'Often ordered
-- with this', 'Something to drink', and five more. A guest reading the
-- menu in Telugu would have got their suggestions captioned in English,
-- which is worse than no caption — it reads as a mistake and it is the
-- last thing they see before deciding to spend more.
--
-- The function now returns a KEY, and the app translates it, for the same
-- reason the status maps hold keys: the database has no business knowing
-- which language a particular guest reads, and a sentence chosen here
-- cannot be changed without a migration.
--
-- It also returns the restaurant's own translations alongside the name
-- and description, so an upsell card can show the dish in the same words
-- the menu showed it in two taps earlier.
--
-- The ranking is untouched.
-- =====================================================================

drop function if exists suggest_upsell(uuid, uuid[], smallint);

create or replace function suggest_upsell(
  p_session_id uuid,
  p_item_ids   uuid[],
  p_limit      smallint default null
)
returns table (
  id                      uuid,
  name                    text,
  name_translations       jsonb,
  description             text,
  description_translations jsonb,
  price_paise             bigint,
  image_url               text,
  diet                    text,
  reason_key              text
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
  cart_courses as (
    select distinct di.course
      from cart c
      join menu_items mi on mi.id = c.item_id
      left join dish_images di on di.id = mi.dish_image_id
     where di.course is not null
  ),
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
    select mi.id, mi.name, mi.name_translations, mi.short_description,
           mi.description_translations, mi.base_price_paise,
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
  select c.id, c.name, c.name_translations, c.short_description,
         c.description_translations, c.base_price_paise, c.image_url, c.diet,
         -- A key, not a sentence. The app owns the wording and the language.
         case
           when c.pairs > 0 then 'upsellPairs'
           when c.course = 'beverage' then 'upsellDrink'
           when c.course = 'bread'    then 'upsellWithCurry'
           when c.course = 'rice'     then 'upsellWithCurry'
           when c.course = 'dessert'  then 'upsellToFinish'
           when c.is_bestseller       then 'upsellPopular'
           else 'upsellMightLike'
         end as reason_key
    from candidate c
   order by
     c.pairs desc,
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

revoke execute on function suggest_upsell(uuid, uuid[], smallint) from public;
grant execute on function suggest_upsell(uuid, uuid[], smallint) to anon, authenticated;

comment on function suggest_upsell(uuid, uuid[], smallint) is
  'Suggestions for one table, ranked by what real baskets contained, then
   by the course the cart is missing. Returns reason_key, not a sentence:
   the app owns the wording and the guest''s language. Authorised by the
   session, never by an argument.';

do $check$
declare
  v_reason text;
begin
  if not has_function_privilege('anon', 'suggest_upsell(uuid, uuid[], smallint)', 'EXECUTE') then
    raise exception 'a guest can no longer be offered anything';
  end if;

  -- The function must hand back keys the app can translate, never prose.
  select string_agg(w, ', ') into v_reason
  from (select unnest(array['upsellPairs','upsellDrink','upsellWithCurry',
                            'upsellToFinish','upsellPopular','upsellMightLike']) as w) k
  where position(k.w in (select prosrc from pg_proc where proname = 'suggest_upsell')) = 0;

  if v_reason is not null then
    raise exception 'suggest_upsell is missing reason keys: %', v_reason;
  end if;

  if (select prosrc from pg_proc where proname = 'suggest_upsell') ilike '%Often ordered with this%' then
    raise exception 'suggest_upsell still returns an English sentence';
  end if;

  raise notice '0056: upsell reasons are keys; the app chooses the language';
end
$check$;
