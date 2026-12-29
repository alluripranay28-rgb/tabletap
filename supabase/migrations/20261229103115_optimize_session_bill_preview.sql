-- Preserve the exact preview contract and security_invoker RLS.
-- invoices_one_live_per_session_idx guarantees at most one matching invoice.
-- Push invoice filtering ahead of expensive aggregates; index session IDs.
SET LOCAL lock_timeout = '10s';
CREATE OR REPLACE VIEW public.v_session_bill_preview WITH (security_invoker = true) AS
SELECT ds.id AS session_id,
    ds.restaurant_id,
    ds.branch_id,
    ds.session_group_id,
    t.label AS table_label,
    ds.status AS session_status,
    ds.bill_requested_at,
    g.total_items,
    g.served_items,
    g.outstanding_items,
    g.eligible AS billing_eligible,
    COALESCE(sums.gross_paise, 0::numeric) AS gross_paise,
    COALESCE(sums.complimentary_paise, 0::numeric) AS complimentary_paise,
    COALESCE(sums.tax_paise, 0::numeric) AS estimated_tax_paise,
    COALESCE(sums.gross_paise, 0::numeric) + COALESCE(sums.tax_paise, 0::numeric) AS estimated_total_paise,
    inv.id AS invoice_id,
    inv.invoice_number,
    inv.status AS invoice_status,
    inv.total_paise AS invoice_total_paise,
    inv.balance_paise AS invoice_balance_paise
   FROM public.dining_sessions ds
     JOIN public.restaurant_tables t ON t.id = ds.table_id
     LEFT JOIN public.invoices inv ON inv.session_id = ds.id AND inv.status IN ('draft','issued','partially_paid','reopened','paid')
     CROSS JOIN LATERAL app.session_billing_eligible(ds.id) g(eligible, total_items, served_items, cancelled_items, outstanding_items)
     LEFT JOIN LATERAL ( SELECT sum(oi.line_total_paise) FILTER (WHERE NOT oi.is_complimentary) AS gross_paise,
            sum(oi.line_total_paise) FILTER (WHERE oi.is_complimentary) AS complimentary_paise,
            sum(oi.line_total_paise * oi.tax_rate_bp / 10000) FILTER (WHERE NOT oi.is_complimentary) AS tax_paise
           FROM public.order_items oi
          WHERE (oi.session_id = ANY (ARRAY(SELECT app.sessions_in_bill_group(ds.id)))) AND oi.status <> 'cancelled'::app.order_item_status) sums ON true;
