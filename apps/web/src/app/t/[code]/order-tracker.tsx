'use client';

import { formatPaise } from '@tabletap/shared';
import { useLocale } from './locale';
import type { GuestStringKey } from '@tabletap/shared';

export type TrackedItem = {
  id: string;
  item_name_snapshot: string;
  variant_name_snapshot: string | null;
  quantity: number;
  status: string;
  line_total_paise: number;
};

export type TrackedOrder = {
  id: string;
  order_number: number;
  sequence_in_session: number;
  status: string;
  placed_at: string;
  promised_minutes: number | null;
  order_items: TrackedItem[];
};

/**
 * What the guest is told each status means. The kitchen's words are not
 * theirs.
 *
 * Keys, not sentences: this map is module level, so there is no translator
 * in scope and no guest whose language to read it in. The component looks
 * each one up when it renders.
 */
const ITEM_LABEL: Record<string, GuestStringKey> = {
  pending: 'sentToKitchen',
  accepted: 'accepted',
  preparing: 'beingCooked',
  ready: 'readyOnItsWay',
  served: 'served',
  cancelled: 'cancelled',
};

const ITEM_TONE: Record<string, string> = {
  pending: 'text-ink-500',
  accepted: 'text-ink-600',
  preparing: 'text-amber-700',
  ready: 'text-emerald-700',
  served: 'text-ink-400',
  cancelled: 'text-rose-700',
};

export function OrderTracker({ orders }: { orders: TrackedOrder[] }) {
  // Before the early return, because hooks do not get to be conditional.
  const { t, f } = useLocale();
  if (!orders.length) return null;

  const live = orders.filter((o) => o.status !== 'cancelled');
  const outstanding = live.reduce(
    (n, o) => n + o.order_items.filter((i) => i.status !== 'served' && i.status !== 'cancelled').length,
    0,
  );

  return (
    <section className="mt-6 px-5">
      <div className="flex items-baseline justify-between">
        <h2 className="text-base font-semibold text-ink-900">{t('yourOrders')}</h2>
        <p className="text-xs text-ink-500">
          {outstanding === 0
            ? t('everythingServed')
            : f(outstanding === 1 ? 'itemStillComing' : 'itemsStillComing', { n: outstanding })}
        </p>
      </div>

      <ul className="mt-3 space-y-3">
        {live.map((order) => (
          <li key={order.id} className="rounded-xl border border-ink-200 bg-white p-3">
            <div className="flex items-baseline justify-between">
              <p className="text-sm font-medium text-ink-900">
                {f('orderNumber', { n: order.order_number })}
                {order.sequence_in_session > 1 && (
                  <span className="ml-2 text-xs font-normal text-ink-500">
                    additional order {order.sequence_in_session}
                  </span>
                )}
              </p>
              <time dateTime={order.placed_at} className="text-xs text-ink-500">
                {new Date(order.placed_at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}
              </time>
            </div>

            <ul className="mt-2 space-y-1.5">
              {order.order_items.map((item) => (
                <li key={item.id} className="flex items-baseline gap-2 text-sm">
                  <span className="shrink-0 tabular text-ink-500">{item.quantity}×</span>
                  <span
                    className={`min-w-0 flex-1 truncate ${
                      item.status === 'cancelled' ? 'text-ink-400 line-through' : 'text-ink-800'
                    }`}
                  >
                    {item.item_name_snapshot}
                    {item.variant_name_snapshot && (
                      <span className="text-ink-500"> · {item.variant_name_snapshot}</span>
                    )}
                  </span>
                  <span className={`shrink-0 text-xs font-medium ${ITEM_TONE[item.status] ?? 'text-ink-500'}`}>
                    {itemLabel(item.status, t)}
                  </span>
                </li>
              ))}
            </ul>

            <p className="mt-2 border-t border-ink-100 pt-2 text-right text-xs tabular text-ink-600">
              {formatPaise(order.order_items.reduce((s, i) => (i.status === 'cancelled' ? s : s + i.line_total_paise), 0))}
            </p>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** A status in the guest's language, or the raw status if we do not know it. */
function itemLabel(status: string, t: (key: GuestStringKey) => string): string {
  const key = ITEM_LABEL[status];
  return key ? t(key) : status;
}
