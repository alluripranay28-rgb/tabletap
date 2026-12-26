-- Receipt identity is frozen when the invoice is issued; no historical GSTIN is inferred from current settings.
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
         nullif(btrim(inv.branch_address_snapshot), '') as branch_address,
         inv.gstin_snapshot as gstin, b.timezone,
         b.phone as branch_phone, inv.restaurant_name_snapshot as restaurant_name,
         rest.logo_url, inv.table_label_snapshot as table_label,
         -- So the receipt wears the restaurant's own palette rather than a
         -- parallel one invented for this page. Same three columns the
         -- guest app resolves through themeVars.
         rest.menu_theme_key, rest.brand_primary, rest.brand_accent,
         inv.invoice_number
    into r
    from receipts rc
    join invoices inv on inv.id = rc.invoice_id
    join branches b on b.id = rc.branch_id
    join restaurants rest on rest.id = rc.restaurant_id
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
    'invoice_number', r.invoice_number,
    'has_visit_rating', exists (select 1 from public.receipt_visit_ratings vr where vr.receipt_id = r.id),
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
    'gstin', r.gstin,
    'timezone', r.timezone,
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
