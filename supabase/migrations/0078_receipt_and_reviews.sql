-- 0078 — the public receipt, and the review prompt on it (modules 27, 28).
--
-- 0011 built `receipts` with an unguessable public_token and said what it was
-- for: "lets a guest reopen their receipt later without an account (module
-- 27) while keeping it out of reach of enumeration". 0023's settle_session
-- has been issuing those receipts all along, snapshotting the branch's review
-- URL onto each one. Nothing ever served the page, so both modules stopped
-- one step short of the guest.
--
-- WHAT A CLICK IS, AND WHAT IT IS NOT
--
-- 0011's comment on review_link_clicks is unusually firm, and it is right:
-- "A click is a click. The spec is explicit that this must not be recorded
-- as a completed review, and there is no column here that could be mistaken
-- for one: Google does not tell us whether a review was written." Nothing
-- here invents that signal, and the screens say "opened", never "reviewed".
--
-- AND WHO IS ASKED
--
-- Everyone who paid, with no rating asked first. Showing the review button
-- only to guests who said they were happy is review gating; Google prohibits
-- it and delisting a restaurant's reviews would be a far worse outcome than
-- a middling one. There is deliberately no "how was it?" step in front of
-- this button. Complaints have their own path (module 44) and it is not
-- wired to this one.

-- The guest's own receipt, by the token printed on it. Reachable without an
-- account, because the person holding it has already left.
create or replace function public.receipt_by_token(p_token text)
returns jsonb
language plpgsql
stable
security definer
set search_path to 'public', 'app', 'extensions'
as $function$
declare r record; v_lines jsonb; v_out jsonb;
begin
  if p_token is null or p_token !~ '^[A-Za-z0-9_-]{24,64}$' then
    -- Refused on shape before it ever reaches the table, so a malformed
    -- guess costs nothing and tells the guesser nothing.
    raise exception 'no such receipt' using errcode = 'no_data_found';
  end if;

  select rc.*, b.name as branch_name,
         concat_ws(', ', b.address_line1, b.address_line2, b.city) as branch_address,
         b.phone as branch_phone, rest.name as restaurant_name,
         rest.logo_url, t.label as table_label,
         -- So the receipt wears the restaurant's own palette rather than a
         -- parallel one invented for this page. Same three columns the
         -- guest app resolves through themeVars.
         rest.menu_theme_key, rest.brand_primary, rest.brand_accent
    into r
    from receipts rc
    join branches b on b.id = rc.branch_id
    join restaurants rest on rest.id = rc.restaurant_id
    left join dining_sessions ds on ds.id = rc.session_id
    left join restaurant_tables t on t.id = ds.table_id
   where rc.public_token = p_token;
  if not found then
    raise exception 'no such receipt' using errcode = 'no_data_found';
  end if;
  if r.expires_at is not null and r.expires_at < now() then
    raise exception 'this receipt has expired' using errcode = 'no_data_found';
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
           'description', il.description,
           'variant', il.variant_description,
           'addons', il.addons_description,
           'quantity', il.quantity,
           'total_paise', il.total_paise) order by il.description), '[]'::jsonb)
    into v_lines
    from invoice_lines il where il.invoice_id = r.invoice_id;

  v_out := jsonb_build_object(
    'receipt_number', r.receipt_number,
    'issued_at', r.issued_at,
    'total_paise', r.total_paise,
    'payment_methods', to_jsonb(r.payment_methods),
    'thank_you_message', r.thank_you_message,
    'restaurant_name', r.restaurant_name,
    'logo_url', r.logo_url,
    'menu_theme_key', r.menu_theme_key,
    'brand_primary', r.brand_primary,
    'brand_accent', r.brand_accent,
    'branch_name', r.branch_name,
    'branch_address', r.branch_address,
    'branch_phone', r.branch_phone,
    'table_label', r.table_label,
    -- The snapshot, not the branch's current link: a receipt shows what it
    -- was issued with, and a branch that later changes or disables its link
    -- does not rewrite receipts already in people's hands.
    'review_url', r.review_url_snapshot,
    'lines', v_lines);

  -- Deliberately absent: the invoice id, the session id, the branch id, any
  -- staff name. A token is a key to one receipt, not to a tenant.
  return v_out;
end;
$function$;

-- Records that the button was opened. Not that a review was written.
create or replace function public.record_review_click(
  p_token  text,
  p_source text default 'receipt'
) returns jsonb
language plpgsql
security definer
set search_path to 'public', 'app', 'extensions'
as $function$
declare r record;
begin
  if p_token is null or p_token !~ '^[A-Za-z0-9_-]{24,64}$' then
    raise exception 'no such receipt' using errcode = 'no_data_found';
  end if;
  if p_source not in ('receipt', 'whatsapp', 'printed_qr', 'sms') then
    raise exception 'unknown source' using errcode = 'invalid_parameter_value';
  end if;

  select rc.id, rc.restaurant_id, rc.branch_id, rc.session_id, rc.review_url_snapshot
    into r from receipts rc where rc.public_token = p_token;
  if not found then
    raise exception 'no such receipt' using errcode = 'no_data_found';
  end if;
  -- No link on the receipt means no button to have been pressed. Recording
  -- a click here would be recording something that did not happen.
  if r.review_url_snapshot is null then
    raise exception 'this receipt carries no review link'
      using errcode = 'invalid_parameter_value';
  end if;

  insert into review_link_clicks (restaurant_id, branch_id, receipt_id, session_id, source)
  values (r.restaurant_id, r.branch_id, r.id, r.session_id, p_source);

  -- The URL comes back from the server rather than being trusted from the
  -- page, so the button cannot be pointed somewhere else by whoever is
  -- holding the receipt.
  return jsonb_build_object('opened', true, 'review_url', r.review_url_snapshot);
end;
$function$;

-- The owner's own link, and the switch for it.
create or replace function public.set_review_link(
  p_branch_id uuid,
  p_url       text,
  p_enabled   boolean
) returns jsonb
language plpgsql
security definer
set search_path to 'public', 'app', 'extensions'
as $function$
declare cs record; v_url text;
begin
  select * into cs from app.current_staff();
  if cs.staff_id is null or not app.staff_can('config.branding') then
    raise exception 'you are not allowed to change the review link'
      using errcode = 'insufficient_privilege';
  end if;
  if not exists (select 1 from branches b
                  where b.id = p_branch_id and b.restaurant_id = cs.restaurant_id) then
    raise exception 'no such branch' using errcode = 'no_data_found';
  end if;
  if not app.restaurant_has_feature(cs.restaurant_id, 'google_reviews') then
    raise exception 'the Google reviews integration is not in your plan'
      using errcode = 'insufficient_privilege', hint = 'feature_not_in_plan';
  end if;

  v_url := nullif(trim(p_url), '');
  if v_url is not null then
    -- A plain https URL on a Google host. Narrow on purpose: the owner is
    -- pasting this from Google's own "share your review form" dialog, and a
    -- typo that silently points guests somewhere else is worse than a
    -- refusal they can read.
    if v_url !~* '^https://(g\.page|search\.google\.com|www\.google\.com|maps\.app\.goo\.gl|goo\.gl)/' then
      raise exception 'that does not look like a Google review link'
        using errcode = 'invalid_parameter_value',
              hint = 'Use the link from Google Business Profile, under Ask for reviews.';
    end if;
  end if;
  if p_enabled and v_url is null then
    raise exception 'there is no link to show guests yet'
      using errcode = 'invalid_parameter_value';
  end if;

  update branches
     set google_review_url = v_url,
         google_review_enabled = coalesce(p_enabled, false)
   where id = p_branch_id;

  -- Receipts already issued keep the link they were issued with; see
  -- receipt_by_token.
  return jsonb_build_object('review_url', v_url, 'enabled', coalesce(p_enabled, false));
end;
$function$;

-- How often the button gets opened, for a branch, over a period. Named
-- "opened", never "reviews": 0011's comment is right that we cannot know.
create or replace function public.review_click_summary(
  p_branch_id uuid,
  p_from      date default null,
  p_to        date default null
) returns jsonb
language plpgsql
stable
security definer
set search_path to 'public', 'app', 'extensions'
as $function$
declare cs record; b record; v_from date; v_to date;
begin
  select * into cs from app.current_staff();
  if cs.staff_id is null or not app.staff_can('reports.view') then
    raise exception 'you are not allowed to see this' using errcode = 'insufficient_privilege';
  end if;
  select * into b from branches where id = p_branch_id and restaurant_id = cs.restaurant_id;
  if not found then
    raise exception 'no such branch' using errcode = 'no_data_found';
  end if;
  v_to   := coalesce(p_to, (now() at time zone b.timezone)::date);
  v_from := coalesce(p_from, v_to - 29);

  return jsonb_build_object(
    'enabled', b.google_review_enabled,
    'has_link', b.google_review_url is not null,
    'from', v_from,
    'to', v_to,
    'opened', (
      select count(*) from review_link_clicks rlc
       where rlc.branch_id = p_branch_id
         and (rlc.clicked_at at time zone b.timezone)::date between v_from and v_to),
    'receipts_with_link', (
      select count(*) from receipts rc
       where rc.branch_id = p_branch_id and rc.review_url_snapshot is not null
         and (rc.issued_at at time zone b.timezone)::date between v_from and v_to),
    -- Grouped first, then aggregated. An earlier version aggregated one row
    -- per click, so jsonb_object_agg kept colliding on the same key and
    -- every source reported exactly 1.
    'by_source', coalesce((
      select jsonb_object_agg(g.source, g.n) from (
        select rlc.source, count(*) as n from review_link_clicks rlc
         where rlc.branch_id = p_branch_id
           and (rlc.clicked_at at time zone b.timezone)::date between v_from and v_to
         group by rlc.source) g), '{}'::jsonb));
end;
$function$;

revoke all on function public.receipt_by_token(text) from public;
revoke all on function public.record_review_click(text, text) from public;
revoke all on function public.set_review_link(uuid, text, boolean) from public;
revoke all on function public.review_click_summary(uuid, date, date) from public;
-- A guest holding a receipt has no account and never will, so these two are
-- the anon role's. The token is the whole of the authorisation, which is why
-- receipt_by_token projects one receipt and nothing that could lead to
-- another.
grant execute on function public.receipt_by_token(text) to anon, authenticated;
grant execute on function public.record_review_click(text, text) to anon, authenticated;
grant execute on function public.set_review_link(uuid, text, boolean) to authenticated;
grant execute on function public.review_click_summary(uuid, date, date) to authenticated;
