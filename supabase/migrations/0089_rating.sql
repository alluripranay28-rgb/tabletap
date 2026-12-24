-- 0089 — the rating the welcome card shows
--
-- The reference keeps this in the owner's own settings: a number from 0 to
-- 5 with "0 hides it", and a count beside it. Not a live Google rating —
-- there is no Google API in this app and the reference labels its own
-- figure "sample". So this is what the restaurant says about itself, shown
-- on its own welcome card, and the honest way to hold that is a column the
-- owner fills in rather than a number we imply we fetched.
--
-- NULL, not 0, for "not set". A restaurant that has not been asked yet and
-- a restaurant that has chosen to hide its rating are different states, and
-- only the first one should change when we start asking.

alter table restaurants
  add column if not exists rating numeric(2,1),
  add column if not exists rating_count integer;

alter table restaurants
  drop constraint if exists restaurants_rating_range;
alter table restaurants
  add constraint restaurants_rating_range
  check (rating is null or (rating >= 0 and rating <= 5));

alter table restaurants
  drop constraint if exists restaurants_rating_count_sane;
alter table restaurants
  add constraint restaurants_rating_count_sane
  check (rating_count is null or rating_count >= 0);

comment on column restaurants.rating is
  'Owner-entered, 0 to 5, shown on the guest welcome card. NULL hides it. Not fetched from any review service.';
comment on column restaurants.rating_count is
  'How many ratings the number above stands for. Shown beside it when both are set.';
