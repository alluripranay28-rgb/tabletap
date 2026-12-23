'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { createClient } from '@/lib/supabase/client';
import { Card, EmptyState, Pill } from '@/components/ui';
import type { DiaryRow, TableOption } from './types';

type Props = { initialRows: DiaryRow[]; tables: TableOption[]; branchId: string | null };

const OPEN_STATUSES = new Set(['pending', 'confirmed']);

export function Diary({ initialRows, tables, branchId }: Props) {
  const supabase = useMemo(() => createClient(), []);
  const [rows, setRows] = useState(initialRows);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ tone: 'ok' | 'bad'; text: string } | null>(null);

  const refresh = useCallback(async () => {
    const { data } = await supabase.from('v_reservation_diary').select('*').order('reserved_for');
    if (data) setRows(data as DiaryRow[]);
  }, [supabase]);

  // `minutes_late` and `table_free_now` are computed at read time, so the
  // screen has to re-read to stay honest about both. A minute is fine: a
  // booking does not become late faster than that.
  useEffect(() => {
    const timer = setInterval(() => void refresh(), 60_000);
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
        const result = (data ?? {}) as { created?: boolean; seated?: boolean; message?: string };
        // A refusal this screen is meant to act on comes back as data, not an
        // error: the table is taken, or someone else holds it.
        if (result.created === false || result.seated === false) {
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

  const upcoming = rows.filter((r) => OPEN_STATUSES.has(r.status));
  const settled = rows.filter((r) => !OPEN_STATUSES.has(r.status));

  return (
    <div className="space-y-4">
      <header className="flex flex-wrap items-baseline justify-between gap-2">
        <h1 className="text-xl font-semibold">Bookings</h1>
        <p className="text-sm text-neutral-500">
          {upcoming.length} expected · today and tomorrow
        </p>
      </header>

      {message ? (
        <p
          role="alert"
          className={`rounded-md px-3 py-2 text-sm ${
            message.tone === 'ok' ? 'bg-green-50 text-green-800' : 'bg-red-50 text-red-700'
          }`}
        >
          {message.text}
        </p>
      ) : null}

      <NewBooking
        tables={tables}
        busy={busy}
        onCreate={(args) =>
          call('create_reservation', { p_branch_id: branchId, ...args }, 'Booked.')
        }
      />

      {upcoming.length === 0 ? (
        <EmptyState title="Nothing booked" body="Bookings for today and tomorrow show up here." />
      ) : (
        <ul className="space-y-2">
          {upcoming.map((row) => (
            <BookingRow
              key={row.reservation_id}
              row={row}
              tables={tables}
              busy={busy}
              onSeat={(tableId) =>
                call(
                  'seat_reservation',
                  { p_reservation_id: row.reservation_id, p_table_id: tableId },
                  `${row.guest_name} seated.`,
                )
              }
              onClose={(outcome) =>
                call(
                  'close_reservation',
                  { p_reservation_id: row.reservation_id, p_outcome: outcome },
                  outcome === 'no_show' ? 'Marked as a no-show.' : 'Cancelled.',
                )
              }
            />
          ))}
        </ul>
      )}

      {settled.length > 0 ? (
        <Card title="Dealt with">
          <ul className="space-y-1 text-sm">
            {settled.map((row) => (
              <li key={row.reservation_id} className="flex flex-wrap items-center gap-2">
                <span className="text-neutral-500">{time(row.reserved_for)}</span>
                <span className="flex-1">{row.guest_name}</span>
                <Pill tone={row.status === 'no_show' ? 'warn' : 'neutral'}>
                  {row.status === 'no_show' ? 'Did not arrive' : row.status}
                </Pill>
              </li>
            ))}
          </ul>
        </Card>
      ) : null}
    </div>
  );
}

function BookingRow({
  row,
  tables,
  busy,
  onSeat,
  onClose,
}: {
  row: DiaryRow;
  tables: TableOption[];
  busy: boolean;
  onSeat: (tableId: string | null) => void;
  onClose: (outcome: 'cancelled' | 'no_show') => void;
}) {
  const [table, setTable] = useState(row.table_id ?? '');

  // Late and still unseated is the thing the host wants to see first; the
  // hold expiring is what turns a late booking into a free table.
  const late = row.minutes_late > 0;

  return (
    <li className="rounded-lg border border-neutral-200 p-3">
      <div className="flex flex-wrap items-center gap-3">
        <span className="font-mono text-sm text-neutral-500">{time(row.reserved_for)}</span>
        <span className="min-w-0 flex-1">
          <span className="font-medium">{row.guest_name}</span>
          <span className="ml-2 text-sm text-neutral-500">
            {row.guest_count} {row.guest_count === 1 ? 'guest' : 'guests'}
          </span>
          {row.occasion ? <span className="ml-2 text-xs text-amber-700">{row.occasion}</span> : null}
        </span>

        {row.table_label ? (
          <Pill tone={row.table_free_now === false ? 'warn' : 'info'}>
            Table {row.table_label}
            {row.table_free_now === false ? ' · taken' : ''}
          </Pill>
        ) : (
          <Pill tone="neutral">No table yet</Pill>
        )}

        {late ? (
          <Pill tone={row.hold_expired ? 'danger' : 'warn'}>
            {row.minutes_late} min late{row.hold_expired ? ' · hold expired' : ''}
          </Pill>
        ) : null}
      </div>

      {row.special_requirements ? (
        <p className="mt-1 text-sm text-neutral-600">{row.special_requirements}</p>
      ) : null}
      {row.guest_phone ? (
        <p className="mt-1 text-xs text-neutral-400">{row.guest_phone}</p>
      ) : null}

      <div className="mt-2 flex flex-wrap items-center gap-2">
        <select
          value={table}
          onChange={(e) => setTable(e.target.value)}
          className="rounded-md border border-neutral-300 px-2 py-1.5 text-sm"
        >
          <option value="">Pick a table</option>
          {tables.map((t) => (
            <option key={t.id} value={t.id}>
              {t.label} · {t.seats} seats
              {t.seats < row.guest_count ? ' (too small)' : ''}
            </option>
          ))}
        </select>
        <button
          type="button"
          disabled={busy || !table}
          onClick={() => onSeat(table || null)}
          className="rounded-md bg-neutral-900 px-3 py-1.5 text-sm text-white disabled:opacity-40"
        >
          Seat them
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() => onClose('no_show')}
          className="rounded-md border border-neutral-300 px-3 py-1.5 text-sm disabled:opacity-40"
        >
          Did not arrive
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() => onClose('cancelled')}
          className="rounded-md border border-neutral-300 px-3 py-1.5 text-sm disabled:opacity-40"
        >
          Cancel
        </button>
      </div>
    </li>
  );
}

function NewBooking({
  tables,
  busy,
  onCreate,
}: {
  tables: TableOption[];
  busy: boolean;
  onCreate: (args: Record<string, unknown>) => void;
}) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [count, setCount] = useState('2');
  const [when, setWhen] = useState(() => defaultSlot());
  const [table, setTable] = useState('');
  const [occasion, setOccasion] = useState('');
  const [requirements, setRequirements] = useState('');
  const [problem, setProblem] = useState<string | null>(null);

  if (!open) {
    return (
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="rounded-md bg-neutral-900 px-3 py-1.5 text-sm text-white"
      >
        Take a booking
      </button>
    );
  }

  return (
    <Card title="New booking">
      <form
        className="space-y-2"
        onSubmit={(e) => {
          e.preventDefault();
          const guests = Number(count);
          if (!name.trim()) {
            setProblem('A booking needs a name to call out.');
            return;
          }
          if (!Number.isFinite(guests) || guests < 1 || guests > 60) {
            setProblem('How many guests? Between 1 and 60.');
            return;
          }
          const at = new Date(when);
          if (Number.isNaN(at.getTime())) {
            setProblem('Check the date and time.');
            return;
          }
          setProblem(null);
          onCreate({
            p_guest_name: name.trim(),
            p_guest_count: guests,
            p_reserved_for: at.toISOString(),
            p_table_id: table || null,
            p_guest_phone: phone.trim() || null,
            p_occasion: occasion.trim() || null,
            p_requirements: requirements.trim() || null,
          });
          setName('');
          setPhone('');
          setOccasion('');
          setRequirements('');
          setOpen(false);
        }}
      >
        <div className="grid gap-2 sm:grid-cols-2">
          <label className="block">
            <span className="mb-1 block text-xs text-neutral-500">Name</span>
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="w-full rounded-md border border-neutral-300 px-2 py-1.5 text-sm"
            />
          </label>
          <label className="block">
            <span className="mb-1 block text-xs text-neutral-500">Phone (optional)</span>
            <input
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              inputMode="tel"
              className="w-full rounded-md border border-neutral-300 px-2 py-1.5 text-sm"
            />
          </label>
          <label className="block">
            <span className="mb-1 block text-xs text-neutral-500">Guests</span>
            <input
              value={count}
              onChange={(e) => setCount(e.target.value)}
              inputMode="numeric"
              className="w-full rounded-md border border-neutral-300 px-2 py-1.5 text-sm"
            />
          </label>
          <label className="block">
            <span className="mb-1 block text-xs text-neutral-500">When</span>
            <input
              type="datetime-local"
              value={when}
              onChange={(e) => setWhen(e.target.value)}
              className="w-full rounded-md border border-neutral-300 px-2 py-1.5 text-sm"
            />
          </label>
          <label className="block">
            <span className="mb-1 block text-xs text-neutral-500">Table (optional)</span>
            <select
              value={table}
              onChange={(e) => setTable(e.target.value)}
              className="w-full rounded-md border border-neutral-300 px-2 py-1.5 text-sm"
            >
              <option value="">Decide on the night</option>
              {tables.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.label} · {t.seats} seats
                </option>
              ))}
            </select>
          </label>
          <label className="block">
            <span className="mb-1 block text-xs text-neutral-500">Occasion (optional)</span>
            <input
              value={occasion}
              onChange={(e) => setOccasion(e.target.value)}
              placeholder="birthday"
              className="w-full rounded-md border border-neutral-300 px-2 py-1.5 text-sm"
            />
          </label>
        </div>

        <label className="block">
          <span className="mb-1 block text-xs text-neutral-500">Anything they asked for</span>
          <input
            value={requirements}
            onChange={(e) => setRequirements(e.target.value)}
            placeholder="High chair, quiet corner"
            className="w-full rounded-md border border-neutral-300 px-2 py-1.5 text-sm"
          />
        </label>

        {problem ? <p className="text-xs text-red-600">{problem}</p> : null}

        <div className="flex gap-2">
          <button
            type="submit"
            disabled={busy}
            className="rounded-md bg-neutral-900 px-3 py-1.5 text-sm text-white disabled:opacity-40"
          >
            Book it
          </button>
          <button
            type="button"
            onClick={() => setOpen(false)}
            className="rounded-md border border-neutral-300 px-3 py-1.5 text-sm"
          >
            Cancel
          </button>
        </div>
      </form>
    </Card>
  );
}

/** The next half hour, which is what most bookings taken at the door are. */
function defaultSlot(): string {
  const at = new Date(Date.now() + 30 * 60_000);
  at.setMinutes(at.getMinutes() < 30 ? 30 : 0, 0, 0);
  if (at.getMinutes() === 0) at.setHours(at.getHours() + 1);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}T${pad(at.getHours())}:${pad(at.getMinutes())}`;
}

function time(iso: string): string {
  return new Date(iso).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' });
}
