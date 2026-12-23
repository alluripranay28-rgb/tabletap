-- =====================================================================
-- 0049 — Six themes was too many; three is the set
--
-- 0048 shipped six. On looking at them together it was clear that an owner
-- choosing an appearance is not picking a palette, they are answering "what
-- kind of place is this" — and that question has three useful answers:
-- a full-service restaurant, a counter-service one, and a cafe. The other
-- three were variations in colour on those same three structures, so they
-- added a longer decision and no new outcome.
--
-- 0048 is left exactly as it ran rather than edited to say three. A
-- migration that has been applied is a record of what happened to the
-- database; rewriting it makes the file history disagree with every live
-- project that already ran it, and the disagreement is invisible until
-- somebody rebuilds from scratch and gets a different schema.
-- =====================================================================

-- Anything on a theme that no longer exists is moved rather than blocking
-- the deploy. 'classic' is the right landing place: it is the only one of
-- the three that makes no assumption about service style.
update restaurants
   set menu_theme_key = 'classic'
 where menu_theme_key not in ('classic', 'quick', 'cafe');

alter table restaurants
  drop constraint if exists restaurants_menu_theme_key_check;

alter table restaurants
  add constraint restaurants_menu_theme_key_check
  check (menu_theme_key in ('classic', 'quick', 'cafe'));

do $assert$
declare v_bad integer;
begin
  select count(*) into v_bad from restaurants
   where menu_theme_key not in ('classic', 'quick', 'cafe');
  if v_bad > 0 then
    raise exception '% restaurant(s) still on a theme that no longer exists', v_bad;
  end if;
end
$assert$;
