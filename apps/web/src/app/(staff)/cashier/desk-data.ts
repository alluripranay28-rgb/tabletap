import type { AwaitingRow, CashRow, CashierBranch, DailyCollectionRow, DailySalesRow, FloorRow, PaymentRow, QueueRow } from './types';

export type DeskTile = {
  key: string;
  sessionId: string | null;
  label: string;
  branchId: string | null;
  zone: string | null;
  status: 'due' | 'dining' | 'free' | 'other';
  stateLabel: string;
  amount: number;
  floor: FloorRow | null;
};

export function buildDeskTiles(floor: FloorRow[], queue: QueueRow[], awaiting: AwaitingRow[], payments: PaymentRow[], cash: CashRow[]): DeskTile[] {
  const bySession = new Map<string, QueueRow[]>();
  for (const row of queue) {
    const list = bySession.get(row.session_id) ?? [];
    list.push(row);
    bySession.set(row.session_id, list);
  }
  const requests = new Map(awaiting.map(row => [row.session_id, row]));
  const represented = new Set<string>();
  // An unclaimed QR is not a cashier task. Open invoices already have tiles.
  // Keep claimed payments visible even without a physical table for reconciliation.
  const claimed = payments.filter(p => p.status === 'awaiting_verification');
  const tasks = new Set([...claimed.map(p => p.session_id), ...cash.map(c => c.session_id)]);
  const tiles: DeskTile[] = floor.map(row => {
    const sessionId = row.session_id;
    if (sessionId) represented.add(sessionId);
    const bills = sessionId ? bySession.get(sessionId) ?? [] : [];
    const request = sessionId ? requests.get(sessionId) : null;
    const due = Boolean(bills.length || request || (sessionId && tasks.has(sessionId)));
    const free = !sessionId && row.state === 'available' && !row.ordering_disabled;
    return {
      key: 'table:' + row.table_id + ':' + (sessionId ?? 'empty'), sessionId, label: 'Table ' + row.label, branchId: row.branch_id,
      zone: row.zone, status: due ? 'due' : sessionId ? 'dining' : free ? 'free' : 'other',
      stateLabel: due ? (bills.length ? 'Open bill' : request ? 'Bill requested' : 'Payment request') :
        row.ordering_disabled ? 'Ordering paused' : row.state.replaceAll('_', ' '),
      amount: bills.length ? bills.reduce((sum, bill) => sum + Number(bill.balance_paise), 0) :
        Number(request?.estimated_total_paise ?? row.running_total_paise ?? 0), floor: row,
    };
  });
  // Takeaways and merged/other sessions can have no visible physical table.
  // They must remain actionable and must never be joined by display label.
  for (const row of [...queue, ...awaiting, ...claimed, ...cash]) {
    if (represented.has(row.session_id)) continue;
    represented.add(row.session_id);
    const bills = bySession.get(row.session_id) ?? [];
    const request = requests.get(row.session_id);
    const name = bills[0]?.table_label ?? request?.table_label ?? null;
    tiles.push({
      key: 'session:' + row.session_id, sessionId: row.session_id, label: name ?? 'Payment request',
      branchId: null, zone: null, status: 'due',
      stateLabel: bills.length ? 'Open bill' : request ? 'Bill requested' : 'Payment request',
      amount: bills.length ? bills.reduce((sum, bill) => sum + Number(bill.balance_paise), 0) :
        Number(request?.estimated_total_paise ?? claimed.find(p => p.session_id === row.session_id)?.amount_paise ??
          cash.find(c => c.session_id === row.session_id)?.amount_due_paise ?? 0),
      floor: null,
    });
  }
  return tiles;
}

export function businessDate(now: Date, timezone: string) {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(now);
  const get = (type: string) => parts.find(part => part.type === type)?.value ?? '';
  return [get('year'), get('month'), get('day')].join('-');
}

export function dailyTotals(now: Date, branches: CashierBranch[], sales: DailySalesRow[], collections: DailyCollectionRow[]) {
  const dates = new Map(branches.map(branch => [branch.id, businessDate(now, branch.timezone)]));
  return {
    collectedPaise: collections.reduce((n, row) => dates.get(row.branch_id) === row.business_date ? n + Number(row.collected_paise) : n, 0),
    paidInvoices: sales.reduce((n, row) => dates.get(row.branch_id) === row.business_date ? n + Number(row.paid_invoices) : n, 0),
  };
}

export function filterSession<T extends { session_id: string }>(rows: T[], tile: DeskTile | null): T[] {
  if (!tile) return rows;
  return tile.sessionId ? rows.filter(row => row.session_id === tile.sessionId) : [];
}

/** Reuse the existing private branch broadcast: no extra socket or polling. */
export function cashierEventTargets(key: string): { tickets: boolean; billing: boolean } {
  const tickets = key === 'order.takeaway_placed' || key === 'order.takeaway_status' || key === 'payment.takeaway_verified';
  return {
    tickets,
    billing: tickets ? key === 'payment.takeaway_verified' : ['bill.', 'invoice.', 'payment.', 'item.', 'order.', 'table.', 'session.', 'shift.', 'cash.', 'cleaning.'].some(prefix => key.startsWith(prefix)),
  };
}
