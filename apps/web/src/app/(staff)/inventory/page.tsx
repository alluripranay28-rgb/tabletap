import { redirect } from 'next/navigation';
import { createClient } from '@/lib/supabase/server';
import { can, getStaffIdentity } from '@/lib/auth';
import { Inventory } from './inventory';
import type { CategoryOption, ExpenseEntryRow, ExpenseSummaryRow, MovementRow, StockRow } from './types';

export const dynamic = 'force-dynamic';

/**
 * Stock and spending (requirements 50, 51).
 *
 * One screen, because the two questions an owner asks at closing are "what
 * are we short of" and "what did we spend", and they are asked together.
 */
export default async function InventoryPage() {
  const identity = await getStaffIdentity();
  if (!identity) redirect('/login');
  const mayStock = can(identity, 'inventory.manage');
  const mayExpense = can(identity, 'expense.manage');
  if (!mayStock && !mayExpense) redirect('/');

  const supabase = await createClient();
  const [stock, movements, expenses, entries, categories, suppliers, units, branches] = await Promise.all([
    mayStock
      ? supabase.from('v_stock_levels').select('*').order('is_low', { ascending: false }).order('name')
      : Promise.resolve({ data: [] }),
    mayStock
      ? supabase
          .from('stock_movements')
          .select('id, ingredient_id, kind, quantity_delta, balance_after, reason, occurred_at')
          .order('occurred_at', { ascending: false })
          .limit(40)
      : Promise.resolve({ data: [] }),
    mayExpense
      ? supabase.from('v_expense_summary').select('*').order('month', { ascending: false }).limit(60)
      : Promise.resolve({ data: [] }),
    mayExpense
      ? supabase
          .from('v_expense_entries')
          .select('*')
          .order('expense_date', { ascending: false })
          .limit(40)
      : Promise.resolve({ data: [] }),
    // Both the shared catalogue (restaurant_id null) and this restaurant's
    // own additions come back; a duplicate key is resolved in favour of the
    // restaurant's by record_expense, not here.
    mayExpense
      ? supabase.from('expense_categories').select('key, label, nature').eq('is_active', true).order('sort_order')
      : Promise.resolve({ data: [] }),
    // Suppliers are needed for deliveries as well as for expenses, so this
    // is no longer gated on expense.manage alone.
    mayStock || mayExpense
      ? supabase.from('suppliers').select('id, name').eq('is_active', true).order('name')
      : Promise.resolve({ data: [] }),
    supabase.from('units_of_measure').select('code').order('code'),
    // An owner spans every branch and has no branch_id of their own, but a
    // delivery lands at one particular door.
    supabase.from('branches').select('id, name').eq('is_active', true).order('name'),
  ]);

  return (
    <Inventory
      stock={(stock.data ?? []) as StockRow[]}
      movements={(movements.data ?? []) as MovementRow[]}
      expenses={(expenses.data ?? []) as ExpenseSummaryRow[]}
      entries={(entries.data ?? []) as ExpenseEntryRow[]}
      categories={(categories.data ?? []) as CategoryOption[]}
      suppliers={(suppliers.data ?? []) as { id: string; name: string }[]}
      units={((units.data ?? []) as { code: string }[]).map((u) => u.code)}
      mayStock={mayStock}
      mayExpense={mayExpense}
      restaurantId={identity.restaurantId}
      branchId={identity.branchId}
      branches={(branches.data ?? []) as { id: string; name: string }[]}
    />
  );
}
