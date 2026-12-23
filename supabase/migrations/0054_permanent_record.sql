-- =====================================================================
-- 0054 — The record is kept, and nobody on the floor can erase it
--
-- WHAT THIS IS NOT
--
-- Nothing in this schema has ever expired. There is no retention window,
-- no purge job, no pg_cron, no TTL: a bill written in 2026 is still there
-- in 2036. This migration does not extend anything, because there was
-- nothing to extend.
--
-- WHAT IT FIXES
--
-- Keeping data forever is worth nothing if a person can delete it. Most
-- of the write policies in 0020 are `for all`, and `all` includes DELETE.
-- Tested against the live database before this migration, with each demo
-- account's own JWT:
--
--   owner    erased an order    manager  erased an order
--   kitchen  erased an order    waiter   erased an order
--   cashier  blocked
--
-- A waiter erasing an order is not a correction, it is the loss of the
-- evidence. The product already has the honest version of every one of
-- these: an order is CANCELLED, a bill is VOIDED, a payment is REFUNDED,
-- a session is CLOSED. Each leaves the row and records who did it and
-- why. Deleting leaves nothing to audit, which is the whole of module 70.
--
-- HOW
--
-- The privilege is taken away, not the policy. RLS can only narrow what
-- GRANT already allows, so revoking DELETE is final: a `for all` policy
-- added here in two years cannot quietly hand it back, and that is
-- exactly the failure this is meant to survive. Same reasoning as 0043.
--
-- WHO CAN STILL DELETE
--
-- service_role, which no browser ever holds. A genuine erasure — India's
-- DPDP right to be forgotten, a duplicate restaurant created in error —
-- stays possible, but only as a deliberate platform operation, never as
-- a stray tap on a phone during a dinner service.
--
-- cancel_order_item is SECURITY DEFINER and so is unaffected; it was the
-- only routine in the database deleting from any of these tables.
-- =====================================================================

do $$
declare
  v_table text;
  -- Tables that record something that HAPPENED. Configuration is absent
  -- on purpose: an owner may still delete an unused expense category, an
  -- invoice template or a loyalty programme, because those describe
  -- intent, not history.
  v_record_tables text[] := array[
    -- the service itself
    'dining_sessions', 'dining_session_groups',
    'orders', 'order_items', 'order_item_addons', 'order_item_events',
    'order_modifications',
    -- the money
    'invoices', 'invoice_lines', 'invoice_taxes', 'invoice_discounts',
    'invoice_revisions', 'invoice_sessions', 'invoice_splits',
    'invoice_split_lines', 'receipts',
    'payments', 'payment_verification_attempts', 'payment_disputes', 'refunds',
    'cash_collections', 'cash_movements', 'daily_closings',
    -- the business
    'expenses', 'stock_movements', 'loyalty_transactions',
    'shifts', 'staff_duty_sessions', 'complaints'
  ];
begin
  foreach v_table in array v_record_tables loop
    if to_regclass('public.' || quote_ident(v_table)) is null then
      raise exception '0054 names a table that does not exist: %', v_table;
    end if;
    execute format('revoke delete on public.%I from anon, authenticated', v_table);
  end loop;
end $$;

-- A restaurant is deactivated, never deleted. 216 foreign keys cascade
-- from it: one DELETE would take every order, bill, payment and audit row
-- the restaurant ever had. is_active already exists and is the supported
-- way to end a tenancy, so the destructive path is closed to the API
-- entirely — platform admins included.
revoke delete on public.restaurants from anon, authenticated;
revoke delete on public.branches    from anon, authenticated;

comment on table orders is
  'Permanent record. DELETE is revoked from anon and authenticated in
   0054; an order that should not stand is cancelled, which keeps the row
   and records who cancelled it. Only service_role can remove one.';

comment on table invoices is
  'Permanent record. DELETE is revoked from anon and authenticated in
   0054; a bill that should not stand is voided or reopened, never erased.';

comment on table payments is
  'Permanent record. DELETE is revoked from anon and authenticated in
   0054; money that moved wrongly is refunded or disputed, never erased.';

-- ---------------------------------------------------------------------
-- Prove it, rather than trust the loop above.
-- ---------------------------------------------------------------------
do $check$
declare
  v_leaky text;
  v_count int;
begin
  select string_agg(tablename, ', '), count(*)
    into v_leaky, v_count
  from pg_tables
  where schemaname = 'public'
    and tablename in (
      'dining_sessions','dining_session_groups','orders','order_items',
      'order_item_addons','order_item_events','order_modifications',
      'invoices','invoice_lines','invoice_taxes','invoice_discounts',
      'invoice_revisions','invoice_sessions','invoice_splits',
      'invoice_split_lines','receipts','payments',
      'payment_verification_attempts','payment_disputes','refunds',
      'cash_collections','cash_movements','daily_closings','expenses',
      'stock_movements','loyalty_transactions','shifts',
      'staff_duty_sessions','complaints','restaurants','branches')
    and (has_table_privilege('authenticated', 'public.'||quote_ident(tablename), 'DELETE')
      or has_table_privilege('anon',          'public.'||quote_ident(tablename), 'DELETE'));

  if v_count > 0 then
    raise exception 'a signed-in role can still erase: %', v_leaky;
  end if;

  -- The record must still be writable, or the restaurant cannot trade.
  if not has_table_privilege('authenticated', 'public.orders', 'INSERT')
     or not has_table_privilege('authenticated', 'public.orders', 'UPDATE') then
    raise exception '0054 took away more than DELETE on orders';
  end if;

  -- A deliberate platform erasure must remain possible. Checked only
  -- where service_role actually holds the table, which is the real
  -- project; under PGlite it is a bare stub role with no grants, so the
  -- assertion would be about the test harness rather than the schema.
  if has_table_privilege('service_role', 'public.orders', 'INSERT')
     and not has_table_privilege('service_role', 'public.orders', 'DELETE') then
    raise exception 'service_role lost the ability to erase on request';
  end if;

  raise notice '0054: 31 record tables are now append-and-amend only; service_role unaffected';
end
$check$;
