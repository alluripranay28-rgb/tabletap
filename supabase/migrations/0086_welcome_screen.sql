-- =====================================================================
-- 0086 — What the welcome screen needs
--
-- A guest who scans the QR lands on a welcome screen before the menu: the
-- restaurant's name and what kind of place it is, which table they are at,
-- whether it is open, and where they are. Everything that screen shows
-- already existed in the schema except one line.
--
--   restaurants.welcome_message   already here — the paragraph under the
--                                 heading. Unchanged.
--   branches.address_line1/2,
--   branches.city, branches.phone  already here, and never read by any
--                                 screen until now.
--   branches.operating_hours      already here, declared in 0002 as
--                                 [{day:0-6, open:'09:00', close:'23:00'}]
--                                 and never written by anything. The shape
--                                 is 0002's; this migration only starts
--                                 using it, and adds the check that keeps
--                                 it to that shape.
--
-- The one genuinely missing thing is the line under the name — "Hyderabadi
-- kitchen and tandoor". That is not the welcome message: the welcome
-- message is addressed to the guest ("order from your phone and we bring
-- it over") and this describes the restaurant to someone who has never
-- been. They read differently, they are written at different times, and an
-- owner who puts the cuisine in the welcome message gets a heading that
-- repeats itself.
-- =====================================================================

alter table restaurants
  add column if not exists tagline text;

comment on column restaurants.tagline is
  'One line describing the kind of place this is, shown under the name on the '
  'guest welcome screen. Not the welcome message, which is addressed to the '
  'guest rather than describing the restaurant.';

-- Long enough for "Authentic Andhra meals and biryani, since 1978", short
-- enough that it cannot become a second paragraph and wreck the heading.
alter table restaurants drop constraint if exists restaurants_tagline_len_check;
alter table restaurants add constraint restaurants_tagline_len_check
  check (tagline is null or char_length(tagline) between 1 and 80);

-- 0002 documented the shape of operating_hours in a comment and nothing
-- ever enforced it, because nothing ever wrote to it. A screen reads it
-- now, so a malformed row would reach a guest's phone as a crash or as
-- "Open undefined to undefined". Rejected at the door instead.
--
-- A CHECK cannot contain a subquery, and walking a json array needs one, so
-- the walk lives in an IMMUTABLE function and the constraint calls it. The
-- function must stay immutable for the constraint to be allowed to use it:
-- it reads nothing but its argument, which is what makes that honest.
create or replace function app.valid_operating_hours(h jsonb)
returns boolean
language sql
immutable
parallel safe
set search_path = ''
as $$
  select jsonb_typeof(h) = 'array'
     and not exists (
       select 1
       from jsonb_array_elements(h) as e
       where jsonb_typeof(e) <> 'object'
          or not (e ? 'day' and e ? 'open' and e ? 'close')
          or jsonb_typeof(e->'day') <> 'number'
          or (e->>'day')   !~ '^[0-6]$'
          or (e->>'open')  !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
          or (e->>'close') !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
     );
$$;

comment on function app.valid_operating_hours(jsonb) is
  'True when the value is [{day:0-6, open:''HH:MM'', close:''HH:MM''}] as 0002 '
  'describes it. Used by the branches check constraint, so it must stay '
  'IMMUTABLE.';

alter table branches drop constraint if exists branches_operating_hours_shape_check;
alter table branches add constraint branches_operating_hours_shape_check
  check (app.valid_operating_hours(operating_hours));

comment on column branches.operating_hours is
  'Opening hours as [{day:0-6, open:''HH:MM'', close:''HH:MM''}], day 0 = Sunday, '
  'in the branch''s own timezone column. A day with no entry is closed. A close '
  'earlier than its open means the day runs past midnight.';

do $assert$
declare
  bad text;
begin
  if (select pg_get_constraintdef(oid) from pg_constraint
      where conname = 'restaurants_tagline_len_check') is null then
    raise exception '0086: the tagline length check was not created';
  end if;

  -- Prove the hours check rejects what it is meant to, rather than trusting
  -- that it compiled. Each of these must come back false.
  foreach bad in array array[
    '[{"day":7,"open":"09:00","close":"23:00"}]',   -- day out of range
    '[{"day":1,"open":"9:00","close":"23:00"}]',    -- unpadded hour
    '[{"day":1,"open":"09:00","close":"24:00"}]',   -- 24 is not a clock hour
    '[{"day":1,"open":"09:00"}]',                   -- missing close
    '[{"day":"1","open":"09:00","close":"23:00"}]', -- day as a string
    '["09:00-23:00"]',                              -- not objects
    '{"day":1,"open":"09:00","close":"23:00"}'      -- not an array
  ]
  loop
    if app.valid_operating_hours(bad::jsonb) then
      raise exception '0086: the hours check accepts %, which it must reject', bad;
    end if;
  end loop;

  -- And that a real week passes.
  if not app.valid_operating_hours(
       '[{"day":0,"open":"11:00","close":"23:30"},{"day":6,"open":"11:00","close":"00:30"}]'::jsonb) then
    raise exception '0086: the hours check rejects a valid week';
  end if;

  -- The default, which every existing branch already holds.
  if not app.valid_operating_hours('[]'::jsonb) then
    raise exception '0086: the hours check rejects the empty default';
  end if;
end
$assert$;
