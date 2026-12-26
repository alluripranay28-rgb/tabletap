'use client';

import { useEffect, useState } from 'react';
import { formatPaise, type GuestStringKey } from '@tabletap/shared';
import { countdownText, estimatedReadyMs, ORDER_STAGES, remainingSeconds, trackingStage, type ClockAnchor, type OrderStage } from '@/lib/order-tracking';
import { useLocale } from './locale';
import { OrderIllustration } from './order-illustration';
import styles from './order-tracker.module.css';

export type TrackedItem = {
  id: string; item_name_snapshot: string; variant_name_snapshot: string | null;
  quantity: number; status: string; line_total_paise: number;
};
export type TrackedOrder = {
  id: string; order_number: number; sequence_in_session: number; status: string;
  placed_at: string; promised_minutes: number | null; estimated_ready_at?: string | null;
  order_items: TrackedItem[];
};

const ITEM_LABEL: Record<string, GuestStringKey> = {
  pending: 'sentToKitchen', accepted: 'accepted', preparing: 'beingCooked',
  ready: 'readyOnItsWay', served: 'served', cancelled: 'cancelled',
};
const ITEM_TONE: Record<string, string> = {
  pending: 'text-ink-500', accepted: 'text-ink-600', preparing: 'text-warn',
  ready: 'text-ok', served: 'text-ink-400', cancelled: 'text-err',
};
const STEP_LABEL: Record<OrderStage, GuestStringKey> = {
  received: 'trackingReceived', accepted: 'accepted', preparing: 'trackingPreparing',
  ready: 'trackingReady', served: 'served',
};
const MESSAGE: Record<OrderStage, GuestStringKey> = {
  received: 'trackingReceivedMessage', accepted: 'trackingAcceptedMessage',
  preparing: 'trackingPreparingMessage', ready: 'trackingReadyMessage', served: 'trackingServedMessage',
};

function isWaiting(stage: OrderStage | 'cancelled') {
  return stage === 'received' || stage === 'accepted' || stage === 'preparing';
}

/** One visible-only interval for every order, no request per tick. The
 * database estimate and sampled server clock are the only timing authority. */
function useTrackingTick(enabled: boolean, anchorClientMs: number | null) {
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!enabled) return;
    let timer: ReturnType<typeof setInterval> | undefined;
    const sync = () => {
      clearInterval(timer);
      if (document.visibilityState !== 'visible') return;
      setTick(performance.now());
      timer = setInterval(() => setTick(performance.now()), 1000);
    };
    // The first snapshot itself supplies time zero. Start refreshing a tick
    // later, avoiding a redundant render on mount. Re-anchor the interval
    // when a snapshot adjusts the server clock so a new ETA starts ticking
    // within a second rather than inheriting the previous timer phase.
    if (document.visibilityState === 'visible') timer = setInterval(() => setTick(performance.now()), 1000);
    document.addEventListener('visibilitychange', sync);
    window.addEventListener('pageshow', sync);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', sync);
      window.removeEventListener('pageshow', sync);
    };
  }, [enabled, anchorClientMs]);
  return tick;
}

export function OrderTracker({ orders, clock, timezone, tableLabel }: {
  orders: TrackedOrder[]; clock: ClockAnchor | null; timezone: string; tableLabel: string;
}) {
  const { t, f, locale } = useLocale();
  const live = orders.filter(o => o.status !== 'cancelled');
  const tracked = live.map(order => ({ order, stage: trackingStage(order), eta: estimatedReadyMs(order) }));
  const tick = useTrackingTick(Boolean(clock && tracked.some(({ stage, eta }) => isWaiting(stage) && eta != null)), clock?.clientMs ?? null);
  if (!orders.length) return null;
  const outstanding = live.reduce((n, o) => n + o.order_items.filter(i => i.status !== 'served' && i.status !== 'cancelled').length, 0);
  const language = locale === 'te' ? 'te-IN' : locale === 'hi' ? 'hi-IN' : 'en-IN';
  const readyFormat = new Intl.DateTimeFormat(language, { timeZone: timezone, hour: 'numeric', minute: '2-digit' });
  const placedFormat = new Intl.DateTimeFormat(language, { timeZone: timezone, day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });

  return (
    <section className="mt-6 px-5">
      <div className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-1">
        <h2 className="text-[18px] font-bold text-ink-900">{t('yourOrders')} · {t('table')} {tableLabel}</h2>
        <p className="text-xs text-ink-500">{outstanding === 0 ? t('everythingServed') : f(outstanding === 1 ? 'itemStillComing' : 'itemsStillComing', { n: outstanding })}</p>
      </div>
      <ul className="mt-3 space-y-4">
        {tracked.map(({ order, stage, eta }) => {
          const waiting = isWaiting(stage);
          const remaining = waiting && eta != null && clock ? remainingSeconds(eta, clock, tick) : null;
          const overdue = remaining === 0;
          const activeIndex = stage === 'cancelled' ? -1 : ORDER_STAGES.indexOf(stage);
          return (
            <li key={order.id} className="rounded-2xl border border-ink-200 surface p-3 shadow-sm sm:p-4">
              {stage !== 'cancelled' && (
                <div className={styles.hero}>
                  <OrderIllustration stage={stage} />
                  <div className={`${styles.heroContent} min-w-0 p-3 sm:p-4`}>
                    <h3 className={`text-base font-bold leading-snug sm:text-lg ${stage === 'ready' || stage === 'served' ? 'text-ok' : 'text-ink-900'}`} aria-live="polite">{t(MESSAGE[stage])}</h3>
                    {waiting && remaining != null && !overdue && (
                      <div className="mt-2 w-fit rounded-xl border border-warn-soft bg-warn-tint px-3 py-1.5 text-warn">
                        <span className="block text-[10px] font-medium">{t('trackingRemaining')}</span>
                        <div role="timer" aria-live="off" className={`${styles.clock} text-3xl font-extrabold leading-none sm:text-4xl`}>{countdownText(remaining)}</div>
                      </div>
                    )}
                    {waiting && overdue && <p className="mt-2 text-sm font-semibold text-warn" role="status">{t('trackingAlmostReady')}</p>}
                    {waiting && eta != null && <p className="mt-2 text-xs text-ink-600"><time dateTime={new Date(eta).toISOString()}>{f('trackingReadyAround', { time: readyFormat.format(eta) })}</time></p>}
                    {waiting && eta == null && <p className="mt-2 text-xs text-ink-600">{t('trackingNoEstimate')}</p>}
                  </div>
                </div>
              )}
              <div className="mt-3 flex flex-wrap items-baseline justify-between gap-2">
                <p className="text-base font-bold text-ink-900">
                  {f('orderNumber', { n: order.order_number })}
                  {order.sequence_in_session > 1 && <span className="ml-2 text-xs font-normal text-ink-500">{f('trackingAdditional', { n: order.sequence_in_session })}</span>}
                </p>
                <span className={`rounded-full border border-current px-2.5 py-0.5 text-xs font-bold ${stage === 'cancelled' ? 'text-err' : stage === 'ready' || stage === 'served' ? 'text-ok' : 'text-warn'}`}>
                  {stage === 'cancelled' ? t('cancelled') : t(STEP_LABEL[stage])}
                </span>
              </div>
              {activeIndex >= 0 && (
                <ol className={`${styles.steps} my-4`}>
                  {ORDER_STAGES.map((step, index) => {
                    const complete = index < activeIndex || stage === 'served';
                    const current = index === activeIndex && stage !== 'served';
                    return (
                      <li key={step} aria-current={current ? 'step' : undefined} className={`${styles.step} ${complete ? styles.done : current ? styles.current : ''}`}>
                        <span className={styles.dot} aria-hidden="true">{complete ? '✓' : current ? '●' : ''}</span>
                        <span className={`${styles.stepLabel} ${complete ? 'text-ok' : current ? 'text-warn' : 'text-ink-500'}`}>{t(STEP_LABEL[step])}</span>
                      </li>
                    );
                  })}
                </ol>
              )}
              <ul className="mt-2 divide-y divide-ink-100 border-y border-ink-100">
                {order.order_items.map(item => (
                  <li key={item.id} className="flex items-baseline gap-2 py-2.5 text-sm">
                    <span className="shrink-0 tabular text-ink-600">{item.quantity}×</span>
                    <span className={`min-w-0 flex-1 break-words ${item.status === 'cancelled' ? 'text-ink-400 line-through' : 'text-ink-800'}`}>
                      {item.item_name_snapshot}{item.variant_name_snapshot && <span className="text-ink-500"> · {item.variant_name_snapshot}</span>}
                    </span>
                    <span className={`max-w-[40%] text-right text-xs font-medium ${ITEM_TONE[item.status] ?? 'text-ink-500'}`}>{ITEM_LABEL[item.status] ? t(ITEM_LABEL[item.status]!) : item.status}</span>
                  </li>
                ))}
              </ul>
              <div className="mt-3 flex flex-wrap items-baseline justify-between gap-2">
                <time dateTime={order.placed_at} className="text-xs text-ink-500">{f('trackingPlaced', { time: placedFormat.format(new Date(order.placed_at)) })}</time>
                <p className="text-base font-bold tabular text-ink-900">{formatPaise(order.order_items.reduce((sum, item) => item.status === 'cancelled' ? sum : sum + item.line_total_paise, 0))}</p>
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
