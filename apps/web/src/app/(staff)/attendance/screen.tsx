'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { formatPaise } from '@tabletap/shared';
import { createClient } from '@/lib/supabase/client';
import {
  correctDutySession, staffAttendance, staffAttendanceDays,
  type AttendanceDay, type AttendanceRow,
} from '@/lib/rpc';
import { Card, EmptyState, Pill, Stat } from '@/components/ui';

const hours = (m: number) => {
  const h = Math.floor(m / 60);
  return h === 0 ? `${m}m` : `${h}h ${String(m % 60).padStart(2, '0')}m`;
};

const clock = (iso: string | null) =>
  iso ? new Date(iso).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' }) : '—';

/** Today, in the browser's own reckoning, which for this audience is IST. */
const today = () => new Date().toISOString().slice(0, 10);
const daysAgo = (n: number) => new Date(Date.now() - n * 86400e3).toISOString().slice(0, 10);

type Period = 'week' | 'month' | 'today';

export function AttendanceScreen({
  branchId, branchName, canCorrect,
}: { branchId: string; branchName: string; canCorrect: boolean }) {
  const [supabase] = useState(createClient);
  const [period, setPeriod] = useState<Period>('week');
  const [rows, setRows] = useState<AttendanceRow[] | null>(null);
  const [openFor, setOpenFor] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [version, setVersion] = useState(0);

  const range = useMemo((): [string, string] => (
    period === 'today' ? [today(), today()]
      : period === 'week' ? [daysAgo(6), today()]
      : [daysAgo(29), today()]
  ), [period]);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const r = await staffAttendance(supabase, branchId, range[0], range[1]);
        if (!cancelled) setRows(r);
      } catch (e) {
        if (!cancelled) setError(e instanceof Error ? e.message : String(e));
      }
    })();
    return () => { cancelled = true; };
  }, [supabase, branchId, range, version]);

  const bumpVersion = useCallback(() => setVersion((v) => v + 1), []);

  const total = rows?.reduce((a, r) => a + Number(r.minutes_worked), 0) ?? 0;
  const capped = rows?.reduce((a, r) => a + Number(r.minutes_auto_capped), 0) ?? 0;
  const onDuty = rows?.filter((r) => r.is_on_duty).length ?? 0;

  return (
    <main className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="text-xl font-semibold text-ink-900">Attendance — {branchName}</h1>
        <div className="ml-auto flex gap-1 rounded-lg border border-ink-200 p-1 text-sm">
          {(['today', 'week', 'month'] as const).map((p) => (
            <button
              key={p} type="button" onClick={() => setPeriod(p)}
              className={`rounded-md px-3 py-1 ${
                period === p ? 'bg-ink-900 text-white' : 'text-ink-600 hover:bg-ink-50'}`}
            >{p === 'today' ? 'Today' : p === 'week' ? 'Last 7 days' : 'Last 30 days'}</button>
          ))}
        </div>
      </div>

      {error && <p role="alert" className="rounded-lg bg-rose-50 px-3 py-2 text-sm text-rose-700">{error}</p>}

      <div className="grid gap-3 sm:grid-cols-3">
        <Stat label="Hours on the floor" value={hours(total)} />
        <Stat label="On duty now" value={String(onDuty)} />
        <Stat label="Not witnessed by the clock" value={capped ? hours(capped) : 'none'}
          hint={capped ? 'auto-capped, someone forgot to clock out' : undefined} />
      </div>

      <Card title="Who worked, and how they did">
        {rows === null ? (
          <p className="text-sm text-ink-500">Reading the clock…</p>
        ) : rows.length === 0 ? (
          <EmptyState title="Nobody clocked in during this period" />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="text-left text-xs uppercase tracking-wide text-ink-500">
                <tr>
                  <th className="pb-2 pr-3 font-medium">Person</th>
                  <th className="pb-2 pr-3 font-medium">Days</th>
                  <th className="pb-2 pr-3 font-medium">Hours</th>
                  <th className="pb-2 pr-3 font-medium">In / out</th>
                  <th className="pb-2 pr-3 font-medium">Served</th>
                  <th className="pb-2 pr-3 font-medium">Requests</th>
                  <th className="pb-2 pr-3 font-medium">Cash</th>
                  <th className="pb-2 font-medium" />
                </tr>
              </thead>
              <tbody className="divide-y divide-ink-100">
                {rows.map((r) => (
                  <tr key={r.staff_id} className="align-top">
                    <td className="py-2 pr-3">
                      <span className="font-medium text-ink-900">{r.full_name}</span>
                      <span className="ml-2 text-xs text-ink-500">{r.role}</span>
                      {r.is_on_duty && (
                        <span className="ml-2 inline-block"><Pill tone="success">on duty</Pill></span>
                      )}
                    </td>
                    <td className="py-2 pr-3 tabular">{r.days_present}</td>
                    <td className="py-2 pr-3 tabular">
                      {hours(Number(r.minutes_worked))}
                      {Number(r.minutes_auto_capped) > 0 && (
                        <span
                          className="ml-1 text-xs text-amber-700"
                          title={`${hours(Number(r.minutes_auto_capped))} of this was capped automatically — a clock-out was missed`}
                        >·capped</span>
                      )}
                    </td>
                    <td className="py-2 pr-3 tabular text-ink-600">
                      {clock(r.first_in)} – {Number(r.still_open) > 0 ? 'still on' : clock(r.last_out)}
                    </td>
                    <td className="py-2 pr-3 tabular">
                      {r.items_served > 0 ? `${r.items_served} / ${r.tables_served} tables` : '—'}
                    </td>
                    <td className="py-2 pr-3 tabular">
                      {r.requests_handled > 0 ? r.requests_handled : '—'}
                      {r.avg_response_seconds != null && (
                        <span className="ml-1 text-xs text-ink-500">
                          {Math.round(Number(r.avg_response_seconds))}s
                        </span>
                      )}
                    </td>
                    <td className="py-2 pr-3 tabular">
                      {Number(r.cash_collected_paise) > 0
                        ? formatPaise(r.cash_collected_paise) : '—'}
                    </td>
                    <td className="py-2 text-right">
                      <button
                        type="button"
                        className="text-xs text-ink-600 underline-offset-2 hover:underline"
                        onClick={() => setOpenFor(openFor === r.staff_id ? null : r.staff_id)}
                      >{openFor === r.staff_id ? 'hide' : 'days'}</button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      {openFor && (
        <DayList
          key={openFor}
          staffId={openFor}
          name={rows?.find((r) => r.staff_id === openFor)?.full_name ?? ''}
          from={range[0]}
          to={range[1]}
          version={version}
          canCorrect={canCorrect}
          onCorrected={bumpVersion}
        />
      )}
    </main>
  );
}

function DayList({
  name, canCorrect, onCorrected, staffId, from, to, version,
}: {
  staffId: string; name: string; from: string; to: string; version: number;
  canCorrect: boolean; onCorrected: () => void;
}) {
  const [supabase] = useState(createClient);
  const [days, setDays] = useState<AttendanceDay[] | null>(null);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const d = await staffAttendanceDays(supabase, staffId, from, to).catch(() => []);
      if (!cancelled) setDays(d);
    })();
    return () => { cancelled = true; };
  }, [supabase, staffId, from, to, version]);

  const [fixing, setFixing] = useState<string | null>(null);
  const [reason, setReason] = useState('');
  const [endAt, setEndAt] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  return (
    <Card title={`${name} — day by day`}>
      {error && <p role="alert" className="mb-2 rounded-lg bg-rose-50 px-3 py-2 text-sm text-rose-700">{error}</p>}
      {days === null ? (
        <p className="text-sm text-ink-500">Reading…</p>
      ) : days.length === 0 ? (
        <EmptyState title="No days in this period" />
      ) : (
        <ul className="divide-y divide-ink-100 text-sm">
          {days.map((d) => (
            <li key={d.business_date} className="flex flex-wrap items-center gap-3 py-2">
              <span className="w-28 tabular text-ink-900">{d.business_date.slice(0, 10)}</span>
              <span className="w-20 tabular">{hours(Number(d.minutes))}</span>
              <span className="tabular text-ink-600">{clock(d.first_in)} – {clock(d.last_out)}</span>
              {d.capped && (
                <span title="Nobody clocked out; the hours were capped automatically">
                  <Pill tone="warn">capped</Pill>
                </span>
              )}
              {d.corrected && <Pill tone="neutral">corrected</Pill>}
              {!d.last_out && <Pill tone="success">still on</Pill>}
              {canCorrect && d.open_session_id && (
                <button
                  type="button"
                  onClick={() => setFixing(
                    fixing === d.open_session_id ? null : d.open_session_id)}
                  className="ml-auto text-xs text-ink-600 underline-offset-2 hover:underline"
                >{fixing === d.open_session_id ? 'cancel' : 'fix the clock-out'}</button>
              )}
            </li>
          ))}
        </ul>
      )}

      {canCorrect && (
        <div className="mt-4 rounded-lg border border-ink-200 bg-ink-50 p-3">
          <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-ink-500">
            Fix a missed clock-out
          </p>
          <p className="mb-2 text-xs text-ink-500">
            Changing someone&rsquo;s hours changes their pay, so the reason is kept
            beside the correction.
          </p>
          {!fixing ? (
            <p className="text-sm text-ink-500">
              Pick a day above that has no clock-out.
            </p>
          ) : (
          <div className="flex flex-wrap items-end gap-2">
            <input
              type="datetime-local" value={endAt}
              onChange={(e) => setEndAt(e.target.value)}
              className="rounded-lg border border-ink-300 surface px-3 py-2 text-sm"
            />
            <input
              type="text" placeholder="Why?" value={reason}
              onChange={(e) => setReason(e.target.value)}
              className="min-w-48 flex-1 rounded-lg border border-ink-300 surface px-3 py-2 text-sm"
            />
            <button
              type="button"
              disabled={busy || !fixing || !endAt || reason.trim() === ''}
              className="rounded-lg bg-ink-900 px-3 py-2 text-sm text-white disabled:opacity-40"
              onClick={() => void (async () => {
                setBusy(true); setError(null);
                try {
                  await correctDutySession(supabase, fixing!,
                    null, new Date(endAt).toISOString(), reason);
                  setFixing(null); setEndAt(''); setReason('');
                  onCorrected();
                } catch (e) {
                  setError(e instanceof Error ? e.message : String(e));
                } finally { setBusy(false); }
              })()}
            >Correct</button>
          </div>
          )}
        </div>
      )}
    </Card>
  );
}
