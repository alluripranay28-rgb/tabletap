/** Combine the branch-level daily sales view into restaurant-level day totals. */
type DailySales = {
  business_date: string;
  paid_invoices: number | string | null;
  total_paise: number | string | null;
  collected_paise: number | string | null;
  average_order_paise: number | string | null;
};

export function aggregateDailySales(rows: DailySales[]) {
  const days = new Map<string, { business_date: string; paid_invoices: number; total_paise: number; collected_paise: number; paid_order_value: number }>();
  for (const row of rows) {
    const day = days.get(row.business_date) ?? {business_date:row.business_date, paid_invoices:0, total_paise:0, collected_paise:0, paid_order_value:0};
    const paid = Number(row.paid_invoices ?? 0);
    day.paid_invoices += paid;
    day.total_paise += Number(row.total_paise ?? 0);
    day.collected_paise += Number(row.collected_paise ?? 0);
    day.paid_order_value += Number(row.average_order_paise ?? 0) * paid;
    days.set(row.business_date, day);
  }
  return [...days.values()].map(day => ({
    business_date: day.business_date,
    paid_invoices: day.paid_invoices,
    total_paise: day.total_paise,
    collected_paise: day.collected_paise,
    average_order_paise: day.paid_invoices ? Math.round(day.paid_order_value / day.paid_invoices) : 0,
  }));
}

export function canPauseTableOrdering(table: {current_session_id: string | null; state: string}): boolean {
  return !table.current_session_id && table.state === 'available';
}
