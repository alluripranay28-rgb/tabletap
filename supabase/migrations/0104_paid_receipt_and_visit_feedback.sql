-- 0104: a settled guest can discover the existing receipt through the same
-- scoped snapshot (no extra socket, poll, or new payment mutation). Private
-- visit feedback is independent of Google and never changes the public link.
-- The guest snapshot runs frequently; index its exact membership lookup.
create index if not exists invoice_sessions_session_lookup_idx
  on public.invoice_sessions(session_id, invoice_id);

create table public.receipt_visit_ratings (
  receipt_id uuid primary key references public.receipts(id) on delete cascade,
  restaurant_id uuid not null references public.restaurants(id) on delete cascade,
  branch_id uuid not null references public.branches(id) on delete cascade,
  rating smallint not null check (rating between 1 and 5),
  note text check (char_length(note) <= 500),
  created_at timestamptz not null default now()
);
create index receipt_visit_ratings_branch_recent_idx
  on public.receipt_visit_ratings(branch_id, created_at desc);
alter table public.receipt_visit_ratings enable row level security;
revoke all on public.receipt_visit_ratings from public, anon, authenticated;
-- No direct guest reads or writes, including guests with a dining JWT.
-- Staff feedback is projected through the permission-checked summary below.

-- The receipt token is the only input that identifies the restaurant.
-- First submission wins, so retries/shared receipts cannot inflate totals.
create function public.submit_visit_rating(p_token text, p_rating integer, p_note text default null)
returns jsonb language plpgsql security definer
set search_path = pg_catalog, public, app
as $$
declare r record;
begin
  if p_token is null or p_token !~ '^[A-Za-z0-9_-]{24,64}$' then
    raise exception 'no such receipt' using errcode = 'no_data_found';
  end if;
  if p_rating is null or p_rating not between 1 and 5 then
    raise exception 'choose a rating from 1 to 5' using errcode = 'invalid_parameter_value';
  end if;
  if char_length(p_note) > 500 then
    raise exception 'feedback must be 500 characters or fewer' using errcode = 'invalid_parameter_value';
  end if;
  select rc.id, rc.restaurant_id, rc.branch_id into r
    from public.receipts rc where rc.public_token = p_token
      and (rc.expires_at is null or rc.expires_at > now());
  if not found then
    raise exception 'no such receipt' using errcode = 'no_data_found';
  end if;
  insert into public.receipt_visit_ratings(receipt_id, restaurant_id, branch_id, rating, note)
    values (r.id, r.restaurant_id, r.branch_id, p_rating, nullif(trim(p_note), ''))
    on conflict(receipt_id) do nothing;
  return jsonb_build_object('submitted', true);
end
$$;

-- Bounded private staff read. Do not expose public tokens or private notes
-- to guests, and check branch membership as well as restaurant identity.
create function public.visit_rating_summary(p_branch_id uuid)
returns jsonb language plpgsql stable security definer
set search_path = pg_catalog, public, app
as $$
declare b record;
begin
  if app.current_staff_id() is null or not app.staff_can('config.branding') then
    raise exception 'you are not allowed to see visit feedback' using errcode = 'insufficient_privilege';
  end if;
  select id, restaurant_id into b from public.branches
    where id = p_branch_id and app.tenant_scope(restaurant_id, id);
  if not found then
    raise exception 'no such branch' using errcode = 'no_data_found';
  end if;
  return jsonb_build_object(
    'count', (select count(*) from public.receipt_visit_ratings where branch_id = b.id),
    'average', (select round(avg(rating), 1) from public.receipt_visit_ratings where branch_id = b.id),
    'recent', coalesce((select jsonb_agg(to_jsonb(f) order by f.created_at desc)
      from (select rating, note, created_at from public.receipt_visit_ratings
            where branch_id = b.id order by created_at desc limit 10) f), '[]'::jsonb)
  );
end
$$;
revoke all on function public.submit_visit_rating(text, integer, text) from public, anon, authenticated, service_role;
grant execute on function public.submit_visit_rating(text, integer, text) to anon, authenticated;
revoke all on function public.visit_rating_summary(uuid) from public, anon, authenticated, service_role;
grant execute on function public.visit_rating_summary(uuid) to authenticated;

-- Keep all existing receipt fields and add only the invoice label and a
-- boolean that prevents a duplicate submission. No private comment is read.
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
         rest.menu_theme_key, rest.brand_primary, rest.brand_accent,
         inv.invoice_number
    into r
    from receipts rc
    join invoices inv on inv.id = rc.invoice_id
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


-- Same invoker snapshot and grants as 0103, with one indexed receipt lookup.
create or replace function public.guest_session_snapshot()
returns jsonb
language sql stable security invoker
set search_path = pg_catalog, public
as $$
  select case when app.current_dining_session_id() is null then null
    else jsonb_build_object(
      'version', public.guest_session_version(),
      'server_now', statement_timestamp(),
      -- Use the immutable invoice membership, not a table label or a
      -- caller-provided invoice ID. All joins still obey guest RLS.
      'receipt_token', (
        select rc.public_token
        from public.invoice_sessions ins
        join public.invoices i on i.id = ins.invoice_id
        join public.receipts rc on rc.invoice_id = i.id
        where ins.session_id = app.current_dining_session_id()
          and i.status = 'paid' and i.balance_paise = 0
          and (rc.expires_at is null or rc.expires_at > now())
        order by rc.issued_at desc, rc.id desc limit 1
      ),
      'orders', coalesce((
        select jsonb_agg(to_jsonb(o) order by o.sequence_in_session, o.id)
        from (
          select r.id, r.order_number, r.sequence_in_session, r.status,
                 r.placed_at, r.promised_minutes,
                 coalesce(r.estimated_ready_at, r.placed_at + make_interval(mins => r.promised_minutes)) as estimated_ready_at,
                 coalesce((
                   select jsonb_agg(to_jsonb(i) order by i.id)
                   from (
                     select id, item_name_snapshot, variant_name_snapshot,
                            quantity, status, line_total_paise
                     from public.order_items
                     where order_id = r.id
                   ) i
                 ), '[]'::jsonb) as order_items
          from public.orders r
          where app.customer_scope(r.session_id)
        ) o
      ), '[]'::jsonb),
      'preview', (
        select to_jsonb(b) from (
          select session_id, table_label, session_status, bill_requested_at,
                 total_items, served_items, outstanding_items, billing_eligible,
                 gross_paise, estimated_tax_paise, estimated_total_paise,
                 invoice_id, invoice_number, invoice_status,
                 invoice_total_paise, invoice_balance_paise
          from public.v_session_bill_preview
          where session_id = app.current_dining_session_id()
        ) b
      ),
      'requests', coalesce((
        select jsonb_agg(to_jsonb(s) order by s.requested_at, s.id)
        from (
          select id, type_label_snapshot as type_label, status, requested_at
          from public.service_requests
          where app.customer_scope(session_id)
            and status in ('open', 'acknowledged', 'escalated')
        ) s
      ), '[]'::jsonb),
      'payments', coalesce((
        select jsonb_agg(to_jsonb(p) - 'created_at' order by p.created_at desc, p.id)
        from (
          select id, method, status, amount_paise, payment_reference,
                 upi_intent_url, upi_payee_snapshot, claimed_at, claimed_utr,
                 rejection_reason, created_at
          from public.payments
          where app.customer_scope(session_id)
        ) p
      ), '[]'::jsonb)
    ) end;
$$;

revoke all on function public.guest_session_snapshot() from public, authenticated, service_role;
grant execute on function public.guest_session_snapshot() to anon;
