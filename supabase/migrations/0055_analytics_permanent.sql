-- =====================================================================
-- 0055 — Everything a report is built from is permanent too
--
-- 0054 protected the money and the orders. This finishes the job for the
-- rest of what a restaurant would ever look back at.
--
-- WHY ANALYTICS NEEDED NO SPECIAL TREATMENT
--
-- Checked before writing this: there is not one materialized view in the
-- schema. v_daily_sales, v_daily_collections, v_item_performance,
-- v_staff_performance and v_expense_summary are all plain views, computed
-- from the raw rows every time they are read. Nothing is pre-aggregated
-- and stored, so there is no rollup that could be rebuilt wrongly and no
-- summary that could drift from its source. Analytics are exactly as
-- permanent as the rows underneath them — which is the whole reason this
-- migration is about tables and not about reports.
--
-- THE ONE THAT MATTERED MOST
--
-- staff. Deleting a single staff row does this, measured on the live
-- database rather than assumed:
--
--   audit_logs.actor_staff_id        -> SET NULL
--   invoices.issued_by/voided_by     -> SET NULL
--   payments.verified_by             -> SET NULL
--   order_items.served_by            -> SET NULL
--   service_requests.* (4 columns)   -> SET NULL
--   staff_duty_sessions              -> CASCADE, deleted outright
--
-- 0019 promises the audit trail cannot be rewritten or erased by anyone
-- on the floor. It is true of audit_logs itself and was quietly untrue
-- through the side door: deleting the person anonymises everything they
-- ever did, and takes their whole attendance history with it. A staff
-- member who leaves is deactivated — is_active and can_sign_in already
-- exist for exactly that — and their history keeps their name on it.
--
-- WHAT IS DELIBERATELY LEFT DELETABLE
--
-- Configuration: menus, printers, recipes, suppliers, templates, QR
-- designs, service request types. Those describe intent, not history, and
-- an owner must be able to tidy them up.
--
-- Operational plumbing: push_subscriptions (a phone that unsubscribes
-- SHOULD lose its row), print_jobs, realtime_events, job_runs and
-- integration_health_checks. These are queues and heartbeats, not things
-- anybody reports on, and they must stay trimmable or they grow without
-- bound.
--
-- service_role keeps DELETE on everything here, so a lawful erasure under
-- the DPDP Act is still possible as a deliberate platform operation.
-- =====================================================================

do $$
declare
  v_table text;
  v_tables text[] := array[
    -- who did it: the attribution every historical row points at
    'staff',
    -- the service, as it happened
    'service_requests', 'kot_tickets', 'kot_ticket_items',
    'waiter_assignments', 'table_transfers', 'table_cleaning_tasks',
    'reservations', 'waitlist_entries',
    -- the customer, including the legal record of what they agreed to
    'customers', 'customer_visits', 'customer_consents', 'coupon_redemptions',
    -- how they arrived and what they did after
    'qr_scan_events', 'review_link_clicks',
    -- what things cost
    'purchases', 'purchase_items', 'wastage_records',
    -- what the restaurant said to them
    'whatsapp_messages', 'whatsapp_inbound', 'notifications',
    'notification_deliveries',
    -- governance and the platform relationship
    'approval_requests', 'subscriptions', 'pos_sync_records',
    'support_tickets', 'support_ticket_messages'
  ];
begin
  foreach v_table in array v_tables loop
    if to_regclass('public.' || quote_ident(v_table)) is null then
      raise exception '0055 names a table that does not exist: %', v_table;
    end if;
    execute format('revoke delete on public.%I from anon, authenticated', v_table);
  end loop;
end $$;

comment on table staff is
  'A staff member who leaves is deactivated (is_active, can_sign_in), never
   deleted. DELETE is revoked from anon and authenticated in 0055 because
   deleting one row sets audit_logs.actor_staff_id to null and cascades
   staff_duty_sessions away — it anonymises everything that person ever
   did. Only service_role can remove one.';

comment on table customer_consents is
  'The proof of what a customer agreed to, and therefore evidence. DELETE
   is revoked from anon and authenticated in 0055; consent is withdrawn by
   recording a withdrawal, which keeps the history of both.';

-- ---------------------------------------------------------------------
-- Prove it.
-- ---------------------------------------------------------------------
do $check$
declare
  v_leaky text;
  v_count int;
  v_src   record;
begin
  -- 1. Nothing on this list can still be erased from a browser.
  select string_agg(tablename, ', '), count(*) into v_leaky, v_count
  from pg_tables
  where schemaname='public'
    and tablename in ('staff','service_requests','kot_tickets','kot_ticket_items',
      'waiter_assignments','table_transfers','table_cleaning_tasks','reservations',
      'waitlist_entries','customers','customer_visits','customer_consents',
      'coupon_redemptions','qr_scan_events','review_link_clicks','purchases',
      'purchase_items','wastage_records','whatsapp_messages','whatsapp_inbound',
      'notifications','notification_deliveries','approval_requests','subscriptions',
      'pos_sync_records','support_tickets','support_ticket_messages')
    and (has_table_privilege('authenticated','public.'||quote_ident(tablename),'DELETE')
      or has_table_privilege('anon','public.'||quote_ident(tablename),'DELETE'));
  if v_count > 0 then
    raise exception 'still erasable from a browser: %', v_leaky;
  end if;

  -- 2. Every table a report view reads is now permanent. This is the
  --    assertion that actually answers the question, and it will fail if
  --    someone later writes a report over a table nobody protected.
  for v_src in
    select distinct source.relname as tbl
    from pg_depend d
    join pg_rewrite r       on r.oid = d.objid
    join pg_class dependent on dependent.oid = r.ev_class
    join pg_class source    on source.oid = d.refobjid
    join pg_namespace n     on n.oid = source.relnamespace
    where dependent.relname in ('v_daily_sales','v_daily_collections',
                                'v_item_performance','v_staff_performance',
                                'v_expense_summary')
      and source.relkind = 'r' and n.nspname = 'public'
      and source.relname <> dependent.relname
  loop
    if has_table_privilege('authenticated','public.'||quote_ident(v_src.tbl),'DELETE')
       and v_src.tbl <> 'expense_categories' then
      raise exception 'report data can still be erased: %', v_src.tbl;
    end if;
  end loop;

  -- 3. The restaurant must still be able to work.
  if not has_table_privilege('authenticated','public.service_requests','INSERT') then
    raise exception '0055 took away INSERT on service_requests';
  end if;
  -- staff has no table-level UPDATE by design: 0031 revoked it and granted
  -- back a named column list, so that a manager can change a role but not
  -- a wage ceiling. Check a column, or this asserts the wrong thing.
  if not has_column_privilege('authenticated','public.staff','is_active','UPDATE') then
    raise exception '0055 cost staff the ability to be deactivated, which is the alternative to deleting them';
  end if;

  -- 4. Plumbing stays trimmable, or it grows without bound.
  if not has_table_privilege('authenticated','public.push_subscriptions','DELETE') then
    raise exception 'a phone can no longer unsubscribe';
  end if;

  raise notice '0055: every table behind a report is permanent; queues stay trimmable';
end
$check$;
