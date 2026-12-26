-- Combine the guest screen's four read-only requests into one consistent
-- statement. SECURITY INVOKER preserves the existing guest RLS policies,
-- including merged bill groups; the session comes from the signed JWT, not
-- an arbitrary caller-supplied UUID. Do not grant staff/public access.
create function public.guest_session_snapshot()
returns jsonb
language sql stable security invoker
set search_path = pg_catalog, public
as $$
  select case when app.current_dining_session_id() is null then null
    else jsonb_build_object(
      'orders', coalesce((
        select jsonb_agg(to_jsonb(o) order by o.sequence_in_session, o.id)
        from (
          select r.id, r.order_number, r.sequence_in_session, r.status,
                 r.placed_at, r.promised_minutes,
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
