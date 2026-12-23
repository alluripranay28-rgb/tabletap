'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { formatPaise } from '@tabletap/shared';
import { createClient } from '@/lib/supabase/client';
import { useRealtimeFeed } from '@/lib/realtime';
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

type TableStyle = { ring: string; bg: string; label: string };

const UNKNOWN_STATE: TableStyle = { ring: 'ring-ink-300', bg: 'bg-ink-100', label: 'Closed' };

const STATE_STYLE: Record<string, TableStyle> = {
  available:         { ring: 'ring-emerald-300', bg: 'bg-emerald-50',  label: 'Free' },
  occupied:          { ring: 'ring-sky-300',     bg: 'bg-sky-50',      label: 'Seated' },
  reserved:          { ring: 'ring-amber-300',   bg: 'bg-amber-50',    label: 'Held' },
  billing_pending:   { ring: 'ring-violet-300',  bg: 'bg-violet-50',   label: 'Billing' },
  cleaning_required: { ring: 'ring-rose-300',    bg: 'bg-rose-50',     label: 'Clean' },
  unavailable:       { ring: 'ring-ink-300',     bg: 'bg-ink-100',     label: 'Closed' },
};

/**
 * The floor, live.
 *
 * Tables are laid out in a grid by zone rather than at their stored pos_x /
 * pos_y. The coordinates exist and a drag-and-drop plan editor can use them,
 * but a plan drawn to scale is only readable once someone has drawn it, and
 * until then a grid a manager can scan beats an accurate scatter of boxes.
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

  const refresh = useCallback(async () => {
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

  const { state } = useRealtimeFeed({
    scope: 'branch',
    scopeId: branchId,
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

  // Occupied minutes come from the view, so they are only as fresh as the
  // last fetch. A quiet floor emits no events; without this the clock on a
  // long-running table would silently stop.
  useEffect(() => {
    const id = setInterval(() => void refresh(), 60_000);
    return () => clearInterval(id);
  }, [refresh]);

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

  const seated = tables.filter((t) => t.session_id).length;
  const onTables = tables.reduce((sum, t) => sum + Number(t.running_total_paise ?? 0), 0);
  const needCleaning = tables.filter((t) => t.cleaning_task_id).length;
  const zones = [...new Set(tables.map((t) => t.zone ?? 'Floor'))];

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between gap-3">
        <h1 className="text-lg font-semibold text-ink-900">Floor</h1>
        <ConnectionBadge state={state} />
      </div>

      <div className="grid gap-3 sm:grid-cols-4">
        <Tile label="Seated" value={`${seated} / ${tables.length}`} />
        <Tile label="On the tables" value={formatPaise(onTables)} hint="Not yet billed" />
        <Tile label="To clean" value={String(needCleaning)} />
        <Tile
          label="Ordering"
          value={branch.ordering_paused ? 'Paused' : 'Open'}
          tone={branch.ordering_paused ? 'danger' : 'normal'}
        />
      </div>

      {zones.map((zone) => (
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
                      <p className="mt-1 truncate text-[11px] text-amber-800">{t.reserved_for_name}</p>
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
                          <span className="rounded bg-white/70 px-1 text-ink-700">joined</span>
                        )}
                        {t.bill_requested_at && (
                          <span className="rounded bg-white/70 px-1 text-violet-800">bill asked</span>
                        )}
                        {t.ordering_disabled && (
                          <span className="rounded bg-white/70 px-1 text-rose-800">no orders</span>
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

      <section className="rounded-xl border border-ink-200 bg-white p-4">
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
    <div className="rounded-xl border border-ink-200 bg-white px-4 py-3">
      <p className="text-xs text-ink-500">{label}</p>
      <p
        className={`mt-0.5 text-lg font-semibold tabular ${
          tone === 'danger' ? 'text-rose-700' : 'text-ink-900'
        }`}
      >
        {value}
      </p>
      {hint && <p className="text-[11px] text-ink-500">{hint}</p>}
    </div>
  );
}
