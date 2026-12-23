-- =====================================================================
-- 0052 — Letting a restaurant translate its own menu
--
-- The guest app now offers English, Telugu and Hindi. Everything the
-- product says is translated in the application; this is the other half:
-- the words the restaurant wrote.
--
-- WHY THESE ARE NOT MACHINE TRANSLATED
--
-- A dish name is the restaurant's, not ours. Beyond that, a menu
-- translated badly is worse than a menu not translated: a guest who cannot
-- tell what they are ordering complains, and where a diet or an allergy is
-- involved it stops being about complaints. So the shape is a restaurant
-- supplying its own, and the guest app showing the original whenever it
-- has not — a dish keeps the name that was typed, inside an interface that
-- is otherwise entirely in the guest's language.
--
-- WHY jsonb AND NOT name_te / name_hi
--
-- A column per language means a migration per language, and this product
-- sells into a country with twenty-two official ones. The settings screen
-- already lists nine. jsonb costs a little validation, written below, and
-- buys the tenth language for free.
--
-- The same shape service_request_types.label_translations has used since
-- 0009 — which, until this release, nothing read. The guest app fetched
-- the column and then displayed the English label regardless. That is
-- fixed in the same change as this.
-- =====================================================================

alter table menu_categories
  add column if not exists name_translations jsonb not null default '{}'::jsonb;

alter table menu_items
  add column if not exists name_translations jsonb not null default '{}'::jsonb,
  add column if not exists description_translations jsonb not null default '{}'::jsonb;

-- Keys are language codes, values are text. Without this a typo puts an
-- object where the app expects a string and the menu renders "[object
-- Object]" to a guest — the kind of defect that only ever shows up in the
-- language nobody on the team reads.
create or replace function app.is_translation_map(p jsonb)
returns boolean
language sql
immutable
set search_path = public, app
as $$
  select p is null
      or (jsonb_typeof(p) = 'object'
          and not exists (
            select 1 from jsonb_each(p) as e(k, v)
            where jsonb_typeof(v) <> 'string'
               or k !~ '^[a-z]{2}$'
          ));
$$;

alter table menu_categories
  drop constraint if exists menu_categories_name_translations_shape;
alter table menu_categories
  add constraint menu_categories_name_translations_shape
  check (app.is_translation_map(name_translations));

alter table menu_items
  drop constraint if exists menu_items_name_translations_shape;
alter table menu_items
  add constraint menu_items_name_translations_shape
  check (app.is_translation_map(name_translations));

alter table menu_items
  drop constraint if exists menu_items_description_translations_shape;
alter table menu_items
  add constraint menu_items_description_translations_shape
  check (app.is_translation_map(description_translations));

alter table service_request_types
  drop constraint if exists service_request_types_label_translations_shape;
alter table service_request_types
  add constraint service_request_types_label_translations_shape
  check (app.is_translation_map(label_translations));

-- Which language a guest last chose, so a returning guest at the same
-- table does not pick again. Nullable: null means they have not chosen,
-- and the restaurant's default_locale applies.
alter table dining_sessions
  add column if not exists guest_locale text
    check (guest_locale is null or guest_locale ~ '^[a-z]{2}$');

-- --- proof -------------------------------------------------------------
do $check$
declare
  v_constraints int;
begin
  -- Test the predicate itself rather than an UPDATE. An UPDATE proves
  -- nothing on an empty table: it touches no row, raises no violation, and
  -- a check written to expect one then "passes" by failing. The first
  -- version of this block did exactly that.
  if app.is_translation_map('{"te": {"oops": 1}}'::jsonb) then
    raise exception 'a nested object was accepted as a translation';
  end if;
  if app.is_translation_map('{"te": 1}'::jsonb) then
    raise exception 'a number was accepted as a translation';
  end if;
  if app.is_translation_map('{"telugu":"x"}'::jsonb) then
    raise exception 'a non language code key was accepted';
  end if;
  if not app.is_translation_map('{"te":"పనీర్ టిక్కా","hi":"पनीर टिक्का"}'::jsonb) then
    raise exception 'a valid translation map was rejected';
  end if;
  if not app.is_translation_map('{}'::jsonb) then
    raise exception 'an empty map was rejected';
  end if;

  -- And that the predicate is actually attached where it matters.
  select count(*) into v_constraints
    from pg_constraint
   where conname in (
     'menu_categories_name_translations_shape',
     'menu_items_name_translations_shape',
     'menu_items_description_translations_shape',
     'service_request_types_label_translations_shape'
   );
  if v_constraints <> 4 then
    raise exception 'expected 4 translation shape constraints, found %', v_constraints;
  end if;

  raise notice 'menu translations: jsonb maps of two-letter codes to text, enforced on 4 tables';
end
$check$;
