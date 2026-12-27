/** Pure kitchen board rules. The database remains the authority for transitions. */
export type KitchenStatus = 'preparing' | 'ready';
export type KitchenItem = { order_item_id: string; order_id: string; status: string; age_minutes: number; minutes_overdue: number; estimated_ready_at: string | null; placed_at?: string | null };

export function nextKitchenStatus(status: string): KitchenStatus | null {
  if (status === 'pending' || status === 'accepted') return 'preparing';
  return status === 'preparing' ? 'ready' : null;
}

export function ageMinutes(row: KitchenItem, now: number, snapshotAt: number): number {
  const placed = Date.parse(row.placed_at ?? '');
  return Number.isFinite(placed) ? Math.max(0, Math.floor((now - placed) / 60000)) :
    Math.max(0, Number(row.age_minutes) || 0) + Math.max(0, Math.floor((now - snapshotAt) / 60000));
}

export function overdueMinutes(row: KitchenItem, now: number, snapshotAt: number): number {
  if (row.status === 'ready' || row.status === 'served' || row.status === 'cancelled') return 0;
  const due = Date.parse(row.estimated_ready_at ?? '');
  if (Number.isFinite(due)) return Math.max(0, Math.floor((now - due) / 60000), Number(row.minutes_overdue) || 0);
  const original = Math.max(0, Number(row.minutes_overdue) || 0);
  return original > 0 ? original + Math.max(0, Math.floor((now - snapshotAt) / 60000)) : 0;
}

export function groupKitchenItems<T extends KitchenItem>(rows: readonly T[]): Array<[string, T[]]> {
  const groups = new Map<string, T[]>();
  for (const row of rows) {
    const group = groups.get(row.order_id);
    if (group) group.push(row);
    else groups.set(row.order_id, [row]);
  }
  return [...groups.entries()];
}

/** Lock synchronously, before React renders; reject overlapping bulk/individual taps. */
export function acquireKitchenItems(locks: Set<string>, ids: readonly string[]): boolean {
  if (!ids.length || ids.some(id => locks.has(id))) return false;
  for (const id of ids) locks.add(id);
  return true;
}

export async function runKitchenBatch<T>(rows: readonly T[], run: (row: T) => Promise<unknown>, concurrency = 4) {
  const results: Array<{ row: T; ok: true } | { row: T; ok: false; error: unknown }> = [];
  const width = Math.max(1, Math.min(4, Math.floor(concurrency) || 1));
  for (let i = 0; i < rows.length; i += width) {
    const batch = rows.slice(i, i + width);
    const settled = await Promise.allSettled(batch.map(row => Promise.resolve().then(() => run(row))));
    settled.forEach((result, j) => results.push(result.status === 'fulfilled'
      ? { row: batch[j]!, ok: true }
      : { row: batch[j]!, ok: false, error: result.reason }));
  }
  return results;
}
