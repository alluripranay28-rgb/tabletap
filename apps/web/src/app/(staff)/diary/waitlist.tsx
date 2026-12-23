'use client';

import { useCallback, useEffect, useState } from 'react';
import { createClient } from '@/lib/supabase/client';
import { Pill } from '@/components/ui';
import type { TableOption } from './types';

export type WaitRow = {
  id: string;
  guest_name: string;
  guest_phone: string | null;
  guest_count: number;
  quoted_wait_minutes: number | null;
  status: 'waiting' | 'notified' | 'seated' | 'left' | 'expired';
  position: number | null;
  joined_at: string;
  notified_at: string | null;
  notes: string | null;
};

function waitedMinutes(since: string): number {
  return Math.max(0, Math.round((Date.now() - new Date(since).getTime()) / 60000));
}

/**
 * The waitlist: people at the door with no booking.
 *
 * It sits under the diary rather than on a page of its own because one
 * person works both at once. The host asked "do you have a table?" gets
 * either a name in the diary or a name in this queue, and when a table
 * clears they look at both lists to decide who gets it.
 */
export function Waitlist({
  initialRows,
  tables,
  branchId,
  branches,
}: {
  initialRows: WaitRow[];
  tables: TableOption[];
  branchId: string | null;
  branches: { id: string; name: string }[];
}) {
  const [supabase] = useState(createClient);
  const [rows, setRows] = useState(initialRows);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ tone: 'ok' | 'bad'; text: string } | null>(null);
  const [open, setOpen] = useState(false);
  // An owner's own branch_id is null by design: they are not posted to one.
  // With a single branch there is nothing to ask, so do not ask.
  const [branch, setBranch] = useState(branchId ?? (branches.length === 1 ? branches[0]!.id : ''));
  const mustPickBranch = !branchId && branches.length > 1;

  const refresh = useCallback(async () => {
    const { data } = await supabase
      .from('waitlist_entries')
      .select('id, guest_name, guest_phone, guest_count, quoted_wait_minutes, status, position, joined_at, notified_at, notes')
      .in('status', ['waiting', 'notified'])
      .order('position');
    if (data) setRows(data as WaitRow[]);
  }, [supabase]);

  useEffect(() => {
    // The quoted wait is only honest if the clock on screen moves.
    const timer = setInterval(refresh, 30_000);
    return () => clearInterval(timer);
  }, [refresh]);

  const call = useCallback(
    async (fn: string, args: Record<string, unknown>, success: string) => {
      setBusy(true);
      setMessage(null);
      const { data, error } = await supabase.rpc(fn, args);
      if (error) {
        setMessage({ tone: 'bad', text: error.message });
      } else {
        const result = (data ?? {}) as { seated?: boolean; updated?: boolean; message?: string };
        // A refusal the host has to act on — the table filled up while they
        // were deciding — arrives as data, not as an error.
        if (result.seated === false || result.updated === false) {
          setMessage({ tone: 'bad', text: result.message ?? 'Refused.' });
        } else {
          setMessage({ tone: 'ok', text: success });
        }
        await refresh();
      }
      setBusy(false);
    },
    [supabase, refresh],
  );

  return (
    <section className="mt-8">
      <div className="mb-3 flex items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold text-ink-900">Waiting at the door</h2>
          <p className="text-xs text-ink-500">
            {rows.length === 0 ? 'Nobody waiting.' : `${rows.length} ${rows.length === 1 ? 'party' : 'parties'}`}
          </p>
        </div>
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          className="pressable rounded-lg bg-[var(--action)] px-4 py-2 text-sm font-semibold text-[var(--on-action)]"
        >
          {open ? 'Close' : 'Add a party'}
        </button>
      </div>

      {message && (
        <p
          className={`mb-3 rounded-lg px-3 py-2 text-sm ${
            message.tone === 'ok'
              ? 'bg-emerald-50 text-emerald-900 ring-1 ring-emerald-200'
              : 'bg-rose-50 text-rose-900 ring-1 ring-rose-200'
          }`}
        >
          {message.text}
        </p>
      )}

      {open && (
        <form
          className="mb-4 grid gap-3 rounded-xl border border-ink-200 surface p-4 sm:grid-cols-4"
          onSubmit={async (event) => {
            event.preventDefault();
            const form = new FormData(event.currentTarget);
            const name = String(form.get('name') ?? '').trim();
            if (!name) return;
            if (!branch) {
              // Silence here was the bug: the form simply did nothing and
              // gave no reason, which is the worst thing a form can do.
              setMessage({ tone: 'bad', text: 'Pick which branch they are waiting at.' });
              return;
            }
            await call(
              'join_waitlist',
              {
                p_branch_id: branch,
                p_guest_name: name,
                p_guest_count: Number(form.get('count') || 2),
                p_guest_phone: String(form.get('phone') ?? '') || null,
                p_quoted_wait_minutes: form.get('wait') ? Number(form.get('wait')) : null,
                p_notes: String(form.get('notes') ?? '') || null,
              },
              `${name} added to the queue.`,
            );
            setOpen(false);
          }}
        >
          {mustPickBranch && (
            <label className="text-xs font-medium text-ink-600">
              Branch
              <select
                value={branch}
                onChange={(e) => setBranch(e.target.value)}
                className="mt-1 w-full rounded-lg border border-ink-300 surface px-3 py-2 text-sm text-ink-900 outline-none focus:border-ink-500"
              >
                <option value="">Which branch?</option>
                {branches.map((b) => (
                  <option key={b.id} value={b.id}>{b.name}</option>
                ))}
              </select>
            </label>
          )}
          <label className="text-xs font-medium text-ink-600">
            Name
            <input name="name" required className="mt-1 w-full rounded-lg border border-ink-300 surface px-3 py-2 text-sm text-ink-900 outline-none focus:border-ink-500" />
          </label>
          <label className="text-xs font-medium text-ink-600">
            People
            <input name="count" type="number" min={1} max={60} defaultValue={2} className="mt-1 w-full rounded-lg border border-ink-300 surface px-3 py-2 text-sm tabular text-ink-900 outline-none focus:border-ink-500" />
          </label>
          <label className="text-xs font-medium text-ink-600">
            Phone
            <input name="phone" inputMode="tel" className="mt-1 w-full rounded-lg border border-ink-300 surface px-3 py-2 text-sm text-ink-900 outline-none focus:border-ink-500" />
          </label>
          <label className="text-xs font-medium text-ink-600">
            Quoted wait (min)
            <input name="wait" type="number" min={0} max={240} className="mt-1 w-full rounded-lg border border-ink-300 surface px-3 py-2 text-sm tabular text-ink-900 outline-none focus:border-ink-500" />
          </label>
          <label className="text-xs font-medium text-ink-600 sm:col-span-3">
            Notes
            <input name="notes" placeholder="High chair, near the window" className="mt-1 w-full rounded-lg border border-ink-300 surface px-3 py-2 text-sm text-ink-900 outline-none focus:border-ink-500" />
          </label>
          <div className="flex items-end">
            <button type="submit" disabled={busy} className="pressable w-full rounded-lg bg-[var(--action)] px-4 py-2 text-sm font-semibold text-[var(--on-action)] disabled:opacity-40">
              Add
            </button>
          </div>
        </form>
      )}

      {rows.length > 0 && (
        <ul className="divide-y divide-ink-200 rounded-xl border border-ink-200 surface">
          {rows.map((row) => {
            const waited = waitedMinutes(row.joined_at);
            // Over the wait they were promised is the thing a host needs to
            // see from across the room, so it is the only thing coloured.
            const overdue = row.quoted_wait_minutes !== null && waited > row.quoted_wait_minutes;
            return (
              <li key={row.id} className="animate-rise p-3">
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                  <span className="inline-flex size-6 shrink-0 items-center justify-center rounded-full bg-ink-100 text-xs font-semibold tabular text-ink-700">
                    {row.position ?? '–'}
                  </span>
                  <span className="text-sm font-semibold text-ink-900">{row.guest_name}</span>
                  <span className="text-sm text-ink-600">
                    {row.guest_count} {row.guest_count === 1 ? 'person' : 'people'}
                  </span>
                  {row.status === 'notified' && <Pill tone="info">called</Pill>}
                  <span className={`text-sm tabular ${overdue ? 'font-semibold text-rose-700' : 'text-ink-500'}`}>
                    waiting {waited}m
                    {row.quoted_wait_minutes !== null && ` of ${row.quoted_wait_minutes}m`}
                  </span>
                  {row.guest_phone && <span className="text-sm text-ink-500">{row.guest_phone}</span>}
                </div>
                {row.notes && <p className="mt-1 text-xs text-ink-500">{row.notes}</p>}

                <div className="mt-2 flex flex-wrap gap-2">
                  <select
                    aria-label={`Seat ${row.guest_name} at`}
                    disabled={busy}
                    defaultValue=""
                    onChange={(event) => {
                      const tableId = event.target.value;
                      if (!tableId) return;
                      event.target.value = '';
                      void call('seat_from_waitlist', { p_entry_id: row.id, p_table_id: tableId },
                        `${row.guest_name} seated.`);
                    }}
                    className="rounded-lg border border-ink-300 surface px-3 py-1.5 text-sm text-ink-800 outline-none focus:border-ink-500"
                  >
                    <option value="">Seat at…</option>
                    {tables.map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.label} · {t.seats}
                      </option>
                    ))}
                  </select>
                  {row.status === 'waiting' && (
                    <button type="button" disabled={busy}
                      onClick={() => void call('update_waitlist_entry', { p_entry_id: row.id, p_status: 'notified' }, `${row.guest_name} called.`)}
                      className="pressable rounded-lg border border-ink-300 px-3 py-1.5 text-sm font-medium text-ink-800 disabled:opacity-40">
                      Call them
                    </button>
                  )}
                  <button type="button" disabled={busy}
                    onClick={() => void call('update_waitlist_entry', { p_entry_id: row.id, p_status: 'left' }, `${row.guest_name} removed.`)}
                    className="pressable rounded-lg border border-ink-300 px-3 py-1.5 text-sm font-medium text-ink-800 disabled:opacity-40">
                    They left
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
