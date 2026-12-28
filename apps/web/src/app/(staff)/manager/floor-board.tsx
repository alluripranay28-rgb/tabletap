'use client';

import Link from 'next/link';
import { useCallback, useRef, useState, useSyncExternalStore } from 'react';
import { formatPaise } from '@tabletap/shared';
import { createClient } from '@/lib/supabase/client';
import { useRealtimeFeed } from '@/lib/realtime';
import { useRefreshQueue } from '@/lib/use-refresh-queue';
import {
  assignTableWaiter,
  mergeSessions,
  setCustomerAnnouncement,
  setOrderingPause,
  transferTable,
  unmergeSessionGroup,
} from '@/lib/rpc';
import { ConnectionBadge } from '@/components/connection-badge';
import { EmergencyControls } from './controls';
import { TableActions } from './table-actions';
import type { BranchControls, FloorRow, WaiterOption } from './types';

const phoneViewport = () => typeof window !== 'undefined' && window.matchMedia('(max-width: 767px)').matches;
const subscribePhone = (onChange: () => void) => {
  const query = window.matchMedia('(max-width: 767px)');
  query.addEventListener('change', onChange);
  return () => query.removeEventListener('change', onChange);
};

type TableStyle = { ring: string; bg: string; label: string };

const UNKNOWN_STATE: TableStyle = { ring: 'ring-ink-300', bg: 'bg-ink-100', label: 'Closed' };

const STATE_STYLE: Record<string, TableStyle> = {
  available:         { ring: 'ring-ok-soft', bg: 'bg-ok-tint',  label: 'Free' },
  occupied:          { ring: 'ring-seated-soft',  bg: 'bg-seated-tint', label: 'Seated' },
  reserved:          { ring: 'ring-warn-soft',   bg: 'bg-warn-tint',    label: 'Held' },
  billing_pending:   { ring: 'ring-bill-soft',    bg: 'bg-bill-tint',   label: 'Billing' },
  cleaning_required: { ring: 'ring-err-soft',    bg: 'bg-err-tint',     label: 'Clean' },
  unavailable:       { ring: 'ring-ink-300',     bg: 'bg-ink-100',     label: 'Closed' },
};

/**
 * The floor, live.
 *
 * Two views. The grid groups tables by zone and shows each one's money,
 * minutes and waiter; the plan draws them where they stand in the room, as
 * laid out in the editor (module 16, 0073).
 *
 * The grid is the default and the plan appears only once somebody has drawn
 * one, because an accurate scatter of boxes is worse than a scannable grid
 * until it is actually accurate. On the plan a table is a tile and not a
 * card: a map's job is to say where, and the detail belongs in the panel
 * that opens when you tap one — which is the same panel the grid opens.
 *
 * Everything that changes a table goes through an RPC and then a refetch of
 * the whole floor. Merging alone touches two tables, a session group and both
 * bills, so patching rows locally would mean reimplementing in TypeScript
 * what the function already decided.
 */
export function FloorBoard({
  branchId,
  initialTables,
  initialWaiters,
  initialBranch,
  can,
}: {
  branchId: string;
  initialTables: FloorRow[];
  initialWaiters: WaiterOption[];
  initialBranch: BranchControls;
  can: {
    transfer: boolean;
    merge: boolean;
    assign: boolean;
    pause: boolean;
    announce: boolean;
  };
}) {
  const supabase = createClient();
  const [tables, setTables] = useState(initialTables);
  const [waiters, setWaiters] = useState(initialWaiters);
  const [branch, setBranch] = useState(initialBranch);
  const [openTableId, setOpenTableId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [controlError, setControlError] = useState<string | null>(null);
  const seq = useRef(0);

  const readSnapshot = useCallback(async () => {
    const mine = ++seq.current;
    const [floor, staff, br] = await Promise.all([
      supabase.from('v_floor_plan').select('*').eq('branch_id', branchId).order('label'),
      supabase
        .from('staff')
        .select('id, full_name, is_on_duty')
        .eq('role', 'waiter')
        .eq('is_active', true)
        .order('full_name'),
      supabase
        .from('branches')
        .select('id, ordering_paused, ordering_paused_reason, customer_announcement')
        .eq('id', branchId)
        .single(),
    ]);
    if (mine !== seq.current) return;
    if (floor.data) setTables(floor.data as FloorRow[]);
    if (staff.data) setWaiters(staff.data as WaiterOption[]);
    if (br.data) setBranch(br.data as BranchControls);
  }, [supabase, branchId]);

  const refresh = useRefreshQueue(readSnapshot);

  const { state } = useRealtimeFeed({
    scope: 'branch',
    scopeId: branchId,
    onRecover: refresh,
    snapshotOnly: true,
    onEvent: (e) => {
      if (
        e.event_key.startsWith('table') ||
        e.event_key.startsWith('order') ||
        e.event_key.startsWith('ordering') ||
        e.event_key.startsWith('bill') ||
        e.event_key.startsWith('invoice') ||
        e.event_key.startsWith('payment') ||
        e.event_key.startsWith('service')
      ) {
        void refresh();
      }
    },
  });

  async function run(work: () => Promise<unknown>, onError: (msg: string) => void) {
    setBusy(true);
    onError('');
    try {
      await work();
      await refresh();
      return true;
    } catch (e) {
      onError(e instanceof Error ? e.message : 'That did not work. Try again.');
      return false;
    } finally {
      setBusy(false);
    }
  }

  const open = tables.find((t) => t.table_id === openTableId) ?? null;
  const [viewChoice, setView] = useState<'grid' | 'plan' | null>(null);
  const mobile = useSyncExternalStore(subscribePhone, phoneViewport, () => false);
  const view = viewChoice ?? (mobile ? 'grid' : 'plan');

  const seated = tables.filter((t) => t.session_id).length;
  const onTables = tables.reduce((sum, t) => sum + Number(t.running_total_paise ?? 0), 0);
  const needCleaning = tables.filter((t) => t.cleaning_task_id).length;
  const zones = [...new Set(tables.map((t) => t.zone ?? 'Floor'))];
  // A plan exists when somebody has placed tables. Derived from the rows
  // rather than kept as a flag on the branch, so clearing the plan in the
  // editor is enough to bring the grid back.
  const hasPlan = tables.some((t) => t.pos_x !== null && t.pos_y !== null);

  return (
    <div className="staff-dashboard space-y-6">
      <div className="staff-page-heading flex items-center justify-between gap-3">
        <h1 className="text-[22px] font-bold text-ink-900">Floor</h1>
        <div className="staff-heading-actions flex items-center gap-3">
          {can.transfer && (
            <Link href="/manager/layout" className="text-sm text-ink-600 underline">
              {hasPlan ? 'Edit plan' : 'Draw the plan'}
            </Link>
          )}
          <ConnectionBadge state={state} />
        </div>
      </div>

      <div className="staff-stats grid gap-3 sm:grid-cols-4">
        <Tile label="Seated" value={`${seated} / ${tables.length}`} />
        <Tile label="On the tables" value={formatPaise(onTables)} hint="Not yet billed" />
        <Tile label="To clean" value={String(needCleaning)} />
        <Tile
          label="Ordering"
          value={branch.ordering_paused ? 'Paused' : 'Open'}
          tone={branch.ordering_paused ? 'danger' : 'normal'}
        />
      </div>

      {hasPlan && (
        <div className="flex items-center gap-2">
          <button
            type="button"
            className={`rounded-lg border px-3 py-1.5 text-sm ${
              view === 'plan' ? 'border-ink-900 bg-ink-900 text-ink-50' : 'border-ink-300'}`}
            onClick={() => setView('plan')}
          >
            Plan
          </button>
          <button
            type="button"
            className={`rounded-lg border px-3 py-1.5 text-sm ${
              view === 'grid' ? 'border-ink-900 bg-ink-900 text-ink-50' : 'border-ink-300'}`}
            onClick={() => setView('grid')}
          >
            Grid
          </button>
        </div>
      )}

      {hasPlan && view === 'plan' && (
        <div className="staff-floor-map relative aspect-square w-full overflow-hidden rounded-xl border border-ink-200 bg-ink-50">
          {tables.filter((t) => t.pos_x !== null && t.pos_y !== null).map((t) => {
            const style = STATE_STYLE[t.state] ?? UNKNOWN_STATE;
            return (
              <button
                key={t.table_id}
                type="button"
                aria-label={`Table ${t.label}, ${style.label}`}
                onClick={() => { setError(null); setOpenTableId(t.table_id); }}
                // One radius, chosen. Writing rounded-md and then adding
                // rounded-full for circles leaves both on the element, and
                // which wins is decided by the order Tailwind happens to
                // emit the two utilities in — not by the order they are
                // written here.
                className={`absolute flex flex-col items-center justify-center
                  text-[10px] font-semibold leading-tight ring-1 ${style.bg} ${style.ring}
                  ${t.shape === 'round' ? 'rounded-full' : t.shape === 'booth' ? 'rounded-t-2xl' : 'rounded-md'}`}
                style={{
                  left: `${(Number(t.pos_x) / 1000) * 100}%`,
                  top: `${(Number(t.pos_y) / 1000) * 100}%`,
                  width: t.shape === 'rect' || t.shape === 'bar' ? '13%' : '9%',
                  height: '9%',
                  transform: 'translate(-50%, -50%)',
                }}
              >
                <span className="text-ink-900">{t.label}</span>
                {t.session_id ? (
                  <span className="font-normal text-ink-700">
                    {formatPaise(t.running_total_paise)}
                  </span>
                ) : (
                  <span className="font-normal text-ink-500">{style.label}</span>
                )}
              </button>
            );
          })}
          {/* A table placed in the editor but since deactivated, or added
              after the plan was drawn, has no position — it would be
              invisible here, so it is named rather than lost. */}
          {tables.some((t) => t.pos_x === null || t.pos_y === null) && (
            <p className="absolute bottom-2 left-2 right-2 rounded bg-warn-tint/90 px-2 py-1 text-[11px] text-warn">
              {tables.filter((t) => t.pos_x === null || t.pos_y === null).map((t) => t.label).join(', ')}
              {' '}not on the plan yet — place them in the editor.
            </p>
          )}
        </div>
      )}

      {(!hasPlan || view === 'grid') && zones.map((zone) => (
        <section key={zone}>
          {zones.length > 1 && (
            <h2 className="mb-2 text-xs font-semibold uppercase tracking-wide text-ink-500">{zone}</h2>
          )}
          <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4 lg:grid-cols-6">
            {tables
              .filter((t) => (t.zone ?? 'Floor') === zone)
              .map((t) => {
                const style = STATE_STYLE[t.state] ?? UNKNOWN_STATE;
                return (
                  <button
                    key={t.table_id}
                    type="button"
                    onClick={() => {
                      setError(null);
                      setOpenTableId(t.table_id);
                    }}
                    className={`rounded-xl px-3 py-2.5 text-left ring-1 ${style.bg} ${style.ring}`}
                  >
                    <div className="flex items-baseline justify-between gap-1">
                      <span className="text-sm font-semibold text-ink-900">{t.label}</span>
                      <span className="text-[11px] text-ink-600">{style.label}</span>
                    </div>

                    {t.session_id ? (
                      <>
                        <p className="mt-1 text-xs tabular font-medium text-ink-900">
                          {formatPaise(t.running_total_paise)}
                        </p>
                        <p className="text-[11px] text-ink-600">
                          {t.occupied_minutes}m
                          {t.items_outstanding > 0 && ` · ${t.items_outstanding} to serve`}
                        </p>
                      </>
                    ) : t.reserved_for_name ? (
                      <p className="mt-1 truncate text-[11px] text-warn">{t.reserved_for_name}</p>
                    ) : (
                      <p className="mt-1 text-[11px] text-ink-500">{t.seats} seats</p>
                    )}

                    <p className="mt-1 truncate text-[11px] text-ink-500">
                      {t.waiter_name ?? (t.session_id ? 'no waiter' : '\u00a0')}
                      {t.waiter_name && t.waiter_on_duty === false && ' · off duty'}
                    </p>

                    {(t.session_group_id || t.ordering_disabled || t.bill_requested_at) && (
                      <p className="mt-1 flex flex-wrap gap-1 text-[10px]">
                        {t.session_group_id && (
                          <span className="rounded surface/70 px-1 text-ink-700">joined</span>
                        )}
                        {t.bill_requested_at && (
                          <span className="rounded surface/70 px-1 text-violet-800">bill asked</span>
                        )}
                        {t.ordering_disabled && (
                          <span className="rounded surface/70 px-1 text-err">no orders</span>
                        )}
                      </p>
                    )}
                  </button>
                );
              })}
          </div>
        </section>
      ))}

      {tables.length === 0 && (
        <p className="rounded-xl bg-ink-50 px-4 py-6 text-center text-sm text-ink-600">
          This branch has no active tables yet.
        </p>
      )}

      <section className="rounded-xl border border-ink-200 surface p-4">
        <h2 className="mb-3 text-sm font-semibold text-ink-900">Emergency controls</h2>
        <EmergencyControls
          branch={branch}
          canPause={can.pause}
          canAnnounce={can.announce}
          busy={busy}
          error={controlError || null}
          onPause={(paused, reason) =>
            void run(() => setOrderingPause(supabase, branchId, paused, reason), setControlError)
          }
          onAnnounce={(message) =>
            void run(() => setCustomerAnnouncement(supabase, branchId, message), setControlError)
          }
        />
      </section>

      {open && (
        <TableActions
          table={open}
          tables={tables}
          waiters={waiters}
          canTransfer={can.transfer}
          canMerge={can.merge}
          canAssign={can.assign}
          busy={busy}
          error={error}
          onClose={() => setOpenTableId(null)}
          onTransfer={(toTableId, reason, waiterFollows) =>
            void run(
              () => transferTable(supabase, open.session_id!, toTableId, reason || undefined, waiterFollows),
              setError,
            ).then((ok) => ok && setOpenTableId(null))
          }
          onMerge={(withSessionId, reason) =>
            void run(
              () => mergeSessions(supabase, [open.session_id!, withSessionId], reason || undefined),
              setError,
            ).then((ok) => ok && setOpenTableId(null))
          }
          onUnmerge={(reason) =>
            void run(
              () => unmergeSessionGroup(supabase, open.session_group_id!, reason),
              setError,
            ).then((ok) => ok && setOpenTableId(null))
          }
          onAssign={(waiterId, reason) =>
            void run(
              () => assignTableWaiter(supabase, open.session_id!, waiterId, reason || undefined),
              setError,
            ).then((ok) => ok && setOpenTableId(null))
          }
        />
      )}
    </div>
  );
}

function Tile({
  label,
  value,
  hint,
  tone = 'normal',
}: {
  label: string;
  value: string;
  hint?: string;
  tone?: 'normal' | 'danger';
}) {
  return (
    <div className="staff-stat rounded-xl border border-ink-200 surface px-4 py-3">
      <p className="text-xs text-ink-500">{label}</p>
      <p
        className={`mt-0.5 text-lg font-semibold tabular ${
          tone === 'danger' ? 'text-err' : 'text-ink-900'
        }`}
      >
        {value}
      </p>
      {hint && <p className="text-[11px] text-ink-500">{hint}</p>}
    </div>
  );
}
