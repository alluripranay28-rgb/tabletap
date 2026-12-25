export const ORDER_STAGES = ['received', 'accepted', 'preparing', 'ready', 'served'] as const;
export type OrderStage = typeof ORDER_STAGES[number];
export type ClockAnchor = { serverMs: number; clientMs: number };

/** Parent status can reflect just one cook's action. Derive the whole-order
 * stage from active items so one ready dish never makes the whole order ready. */
export function trackingStage(order: { status: string; order_items: { status: string }[] }): OrderStage | 'cancelled' {
  if (order.status === 'cancelled') return 'cancelled';
  const items = order.order_items.filter(i => i.status !== 'cancelled');
  if (!items.length) {
    if (order.order_items.length) return 'cancelled';
    return ORDER_STAGES.includes(order.status as OrderStage) ? order.status as OrderStage : 'received';
  }
  if (items.every(i => i.status === 'served')) return 'served';
  if (items.every(i => i.status === 'ready' || i.status === 'served')) return 'ready';
  if (items.some(i => ['preparing', 'ready', 'served'].includes(i.status))) return 'preparing';
  if (items.some(i => i.status === 'accepted')) return 'accepted';
  return 'received';
}

export function estimatedReadyMs(order: { estimated_ready_at?: string | null; placed_at: string; promised_minutes: number | null }): number | null {
  const estimate = order.estimated_ready_at ? Date.parse(order.estimated_ready_at) : NaN;
  if (Number.isFinite(estimate)) return estimate;
  const start = Date.parse(order.placed_at);
  return Number.isFinite(start) && order.promised_minutes != null && Number.isFinite(order.promised_minutes) && order.promised_minutes >= 0
    ? start + order.promised_minutes * 60_000 : null;
}

export function serverClockAnchor(serverTime: string, started: number, received: number): ClockAnchor | null {
  const serverMs = Date.parse(serverTime);
  if (!Number.isFinite(serverMs)) return null;
  return { serverMs: serverMs + Math.max(0, received - started) / 2, clientMs: received };
}

export function remainingSeconds(eta: number, anchor: ClockAnchor, clientTime: number): number {
  return Math.max(0, Math.ceil((eta - anchor.serverMs - Math.max(0, clientTime - anchor.clientMs)) / 1000));
}

export function countdownText(seconds: number): string {
  return String(Math.floor(seconds / 60)).padStart(2, '0') + ':' + String(seconds % 60).padStart(2, '0');
}
