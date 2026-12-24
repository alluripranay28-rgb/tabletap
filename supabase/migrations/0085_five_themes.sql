-- =====================================================================
-- 0085 — Five themes, from the owner's own reference
--
-- 0048 shipped six, 0049 cut them to three on the reasoning that an owner
-- choosing an appearance is answering "what kind of place is this", and that
-- the question had three useful answers. That reasoning still holds; what
-- changed is the answer set.
--
-- The owner supplied a reference build with five themes in it — Indian
-- Spice, Fast Food, Fresh & Green, Royal Dining, Coffee House — and asked
-- for those. Two of them are kinds of place the three did not cover:
--
--   Fresh & Green  — vegetarian and South Indian, which in this market is
--                    not a variation on full-service, it is a different
--                    promise made to the guest at the door.
--   Royal Dining   — fine dining, and the only dark theme of the five. A
--                    dark menu is a different reading experience, not a
--                    different colour of the same one.
--
-- The other three keep their stored keys and take the reference's palettes:
--
--   classic -> Indian Spice    quick -> Fast Food    cafe -> Coffee House
--
-- The keys are not renamed. `menu_theme_key` has held these three strings
-- since 0002 and they are what the live row contains; renaming them would
-- mean rewriting live data to gain nothing that a label does not already
-- give. The key is storage, the label is what an owner reads.
--
-- 0048 and 0049 are left exactly as they ran. A migration that has been
-- applied is a record of what happened to the database.
-- =====================================================================

alter table restaurants
  drop constraint if exists restaurants_menu_theme_key_check;

alter table restaurants
  add constraint restaurants_menu_theme_key_check
  check (menu_theme_key in ('classic', 'quick', 'cafe', 'green', 'royal'));

-- Nothing is moved: this migration only widens the set, so every row that
-- was valid before is valid now. The assert is here because a widening that
-- silently failed would be invisible until an owner picked one of the two
-- new themes and the save was rejected in front of them.
do $assert$
declare
  v_bad integer;
  v_def text;
begin
  select count(*) into v_bad from restaurants
   where menu_theme_key not in ('classic', 'quick', 'cafe', 'green', 'royal');
  if v_bad > 0 then
    raise exception '% restaurant(s) are on a theme that is not one of the five', v_bad;
  end if;

  -- Read the constraint rather than probing it with a row. `restaurants` is
  -- a tenant table with triggers and an audit trail on it; a throwaway insert
  -- to find out whether a CHECK admits a value would leave a trail of its own
  -- and fire whatever else is watching that table.
  select pg_get_constraintdef(c.oid) into v_def
    from pg_constraint c
    join pg_class t on t.oid = c.conrelid
   where t.relname = 'restaurants'
     and c.conname = 'restaurants_menu_theme_key_check';

  if v_def is null then
    raise exception 'the theme key constraint is missing after this migration';
  end if;
  if v_def not like '%green%' or v_def not like '%royal%' then
    raise exception 'the constraint still refuses the new theme keys: %', v_def;
  end if;
end
$assert$;
