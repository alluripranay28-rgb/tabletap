export type StockRow = {
  ingredient_id: string;
  name: string;
  category: string | null;
  unit_code: string;
  stock_quantity: number;
  min_stock_quantity: number;
  reorder_quantity: number | null;
  avg_cost_paise: number;
  low_stock_notified_at: string | null;
  supplier_name: string | null;
  is_low: boolean;
  short_by: number;
  stock_value_paise: number;
};

export type MovementRow = {
  id: number;
  ingredient_id: string;
  kind: 'purchase' | 'consumption' | 'wastage' | 'adjustment' | 'return' | 'opening' | 'transfer';
  quantity_delta: number;
  balance_after: number | null;
  reason: string | null;
  occurred_at: string;
};

export type ExpenseSummaryRow = {
  category: string;
  category_nature: 'fixed' | 'variable';
  month: string;
  entries: number;
  total_paise: number;
  tax_paise: number;
  recurring_entries: number;
};

export const MOVEMENT_LABELS: Record<MovementRow['kind'], string> = {
  purchase: 'Delivered',
  consumption: 'Used in service',
  wastage: 'Wasted',
  adjustment: 'Counted',
  return: 'Returned',
  opening: 'Opening stock',
  transfer: 'Moved branch',
};

export type ExpenseEntryRow = {
  expense_id: string;
  expense_date: string;
  category_key: string;
  category: string;
  category_nature: 'fixed' | 'variable';
  description: string;
  reference: string | null;
  amount_paise: number;
  tax_paise: number;
  payment_method: string | null;
  is_recurring: boolean;
  recurrence: string | null;
  supplier_name: string | null;
  recorded_by_name: string | null;
};

export type CategoryOption = { key: string; label: string; nature: string };
