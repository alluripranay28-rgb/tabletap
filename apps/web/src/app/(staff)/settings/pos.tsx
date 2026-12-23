'use client';

import { useCallback, useState } from 'react';
import { createClient } from '@/lib/supabase/client';
import { Card, EmptyState, Pill } from '@/components/ui';

export type PosRow = {
  id: string; branch_id: string | null; vendor: string; mode: string;
  base_url: string | null; is_enabled: boolean; status: string;
  last_sync_at: string | null; last_error_code: string | null;
  last_error_detail: string | null; consecutive_failures: number;
  pending: number; failed: number; awaiting_export: number; synced: number;
};

const MODES = [
  { key: 'manual', label: 'Export by hand' },
  { key: 'csv_export', label: 'Export by hand (CSV)' },
  { key: 'api_push', label: 'Send to a URL' },
  { key: 'webhook', label: 'Webhook' },
] as const;
const field =
  'rounded-lg border border-ink-300 surface px-3 py-2 text-sm text-ink-900 outline-none focus:border-ink-500';

function csvCell(v: unknown): string {
  const s = v === null || v === undefined ? '' : String(v);
  // Quote anything that would otherwise break the row apart, and double any
  // quote inside it. A dish called 3" Pizza, Large has both.
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/**
 * The restaurant's own POS, and the export that works without one.
 *
 * TableTap is not replacing the POS the restaurant already paid for. The
 * accountant works in it, GST returns are filed from it, and what the owner
 * wants is for a bill settled at the table to turn up there without anybody
 * retyping it at midnight.
 *
 * The export is the part that works today, with no vendor account and no
 * credentials: one row per bill, in rupees, which is what a POS import and an
 * accountant both expect. Sending to a URL is there for restaurants whose
 * vendor or integrator gives them an endpoint.
 */
export function Pos({
  integrations: initial,
  branches,
  restaurantId,
}: {
  integrations: PosRow[];
  branches: { id: string; name: string }[];
  restaurantId: string;
}) {
  const [supabase] = useState(createClient);
  const [rows, setRows] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);

  const today = new Date().toISOString().slice(0, 10);
  const monthStart = `${today.slice(0, 7)}-01`;
  const [from, setFrom] = useState(monthStart);
  const [to, setTo] = useState(today);
  const [branch, setBranch] = useState('');

  const refresh = useCallback(async () => {
    const { data } = await supabase.from('v_pos_integrations').select('*').order('vendor');
    if (data) setRows(data as PosRow[]);
  }, [supabase]);

  const download = useCallback(async () => {
    setBusy(true); setError(null); setNote(null);
    const { data, error: failure } = await supabase.rpc('export_pos_rows', {
      p_from: from, p_to: to, p_branch_id: branch || null,
    });
    if (failure) { setError(failure.message); setBusy(false); return; }

    const bills = (data ?? []) as Record<string, unknown>[];
    if (bills.length === 0) {
      setError('No settled bills in those dates.');
      setBusy(false);
      return;
    }

    // Rupees in the file, paise in the database. An accountant's import
    // expects rupees, and this is the one place the conversion belongs.
    const money = (p: unknown) => (Number(p ?? 0) / 100).toFixed(2);
    const header = ['Invoice', 'Settled at', 'Table', 'Guests', 'Gross', 'Discount',
      'Taxable', 'Tax', 'Service charge', 'Total', 'Status', 'Paid by'];
    const body = bills.map((b) => [
      b.invoice_number, b.settled_at, b.table_label, b.guests,
      money(b.gross_paise), money(b.discount_paise), money(b.taxable_paise),
      money(b.tax_paise), money(b.service_charge_paise), money(b.total_paise),
      b.status, b.methods,
    ].map(csvCell).join(','));

    // A BOM, because Excel on a Hindi or Telugu Windows install otherwise
    // reads a UTF-8 file as the local code page and mangles every name.
    const blob = new Blob([`\ufeff${[header.join(','), ...body].join('\r\n')}\r\n`],
      { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `bills-${from}-to-${to}.csv`;
    a.click();
    URL.revokeObjectURL(url);

    setNote(`${bills.length} bill${bills.length === 1 ? '' : 's'} exported.`);
    setBusy(false);
  }, [supabase, from, to, branch]);

  return (
    <Card title="Billing software (POS)">
      {error && <p role="alert" className="mb-3 rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}
      {note && <p role="status" className="mb-3 rounded-md bg-emerald-50 px-3 py-2 text-sm text-emerald-800">{note}</p>}

      <div className="rounded-lg border border-ink-200 p-3">
        <h3 className="text-xs font-semibold uppercase tracking-wide text-ink-500">
          Export bills
        </h3>
        <p className="mt-1 text-sm text-ink-600">
          One row per settled bill, in rupees — ready for your accountant or your billing
          software&apos;s import. This works whether or not anything is connected below.
        </p>
        <div className="mt-2 flex flex-wrap items-end gap-2">
          <label className="text-xs text-ink-600">
            From
            <input type="date" value={from} max={to} onChange={(e) => setFrom(e.target.value)}
              className={`mt-0.5 block tabular ${field}`} />
          </label>
          <label className="text-xs text-ink-600">
            To
            <input type="date" value={to} min={from} onChange={(e) => setTo(e.target.value)}
              className={`mt-0.5 block tabular ${field}`} />
          </label>
          {branches.length > 1 && (
            <label className="text-xs text-ink-600">
              Branch
              <select value={branch} onChange={(e) => setBranch(e.target.value)}
                className={`mt-0.5 block ${field}`}>
                <option value="">All branches</option>
                {branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
              </select>
            </label>
          )}
          <button
            type="button" disabled={busy} onClick={() => void download()}
            className="pressable rounded-lg bg-[var(--action)] px-4 py-2 text-sm font-semibold text-[var(--on-action)] disabled:opacity-40"
          >
            Download CSV
          </button>
        </div>
      </div>

      <h3 className="mt-5 text-xs font-semibold uppercase tracking-wide text-ink-500">
        Connected software
      </h3>
      {rows.length === 0 ? (
        <EmptyState
          title="Nothing connected"
          body="Add your billing software to have settled bills sent to it automatically. Until then, use the export above."
        />
      ) : (
        <ul className="mt-2 divide-y divide-ink-100">
          {rows.map((p) => (
            <li key={p.id} className="animate-rise py-3">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <span className="font-medium text-ink-900">{p.vendor}</span>
                <span className="text-xs text-ink-500">
                  {MODES.find((m) => m.key === p.mode)?.label ?? p.mode}
                </span>
                {/* 'degraded' while it is still retrying, 'error' once it has
                    given up: "slow" and "broken" need different answers. */}
                <Pill
                  tone={
                    !p.is_enabled ? 'neutral'
                      : p.status === 'ok' ? 'success'
                      : p.status === 'degraded' ? 'warn'
                      : p.status === 'error' ? 'danger' : 'info'
                  }
                >
                  {p.is_enabled ? p.status : 'off'}
                </Pill>
                <button
                  type="button" disabled={busy}
                  onClick={() => {
                    void (async () => {
                      setBusy(true); setError(null); setNote(null);
                      const { error: failure } = await supabase
                        .from('pos_integrations')
                        .update({ is_enabled: !p.is_enabled })
                        .eq('id', p.id);
                      if (failure) setError(failure.message);
                      else { await refresh(); setNote(p.is_enabled ? 'Turned off.' : 'Turned on.'); }
                      setBusy(false);
                    })();
                  }}
                  className="pressable ml-auto rounded-lg border border-ink-300 px-3 py-1.5 text-sm font-medium text-ink-800 disabled:opacity-40"
                >
                  {p.is_enabled ? 'Turn off' : 'Turn on'}
                </button>
              </div>
              <p className="mt-1 text-sm tabular text-ink-600">
                {p.synced} sent
                {p.pending > 0 && ` · ${p.pending} waiting`}
                {p.failed > 0 && ` · ${p.failed} failed`}
                {/* Not "pending": nothing will send these, and saying pending
                    would read as a broken connection. */}
                {p.awaiting_export > 0 && ` · ${p.awaiting_export} to export by hand`}
                {p.last_sync_at && ` · last ${new Date(p.last_sync_at).toLocaleString('en-IN')}`}
              </p>
              {p.last_error_code && (
                <p className="mt-0.5 text-xs text-red-700">
                  {p.last_error_code}
                  {p.last_error_detail ? ` — ${p.last_error_detail}` : ''}
                </p>
              )}
            </li>
          ))}
        </ul>
      )}

      <form
        className="mt-3 grid gap-2 sm:grid-cols-4"
        onSubmit={(e) => {
          e.preventDefault();
          const f = new FormData(e.currentTarget);
          const vendor = String(f.get('vendor') ?? '').trim();
          const mode = String(f.get('mode') ?? 'manual');
          const url = String(f.get('url') ?? '').trim();
          const form = e.currentTarget;
          if (!vendor) return;
          void (async () => {
            setBusy(true); setError(null); setNote(null);
            const { error: failure } = await supabase.from('pos_integrations').insert({
              restaurant_id: restaurantId,
              vendor,
              mode,
              base_url: url || null,
              is_enabled: true,
              status: mode === 'manual' || mode === 'csv_export' ? 'ok' : 'not_configured',
            });
            if (failure) setError(failure.message);
            else {
              await refresh();
              setNote('Added. Bills settled from now on will be recorded for it.');
              form.reset();
            }
            setBusy(false);
          })();
        }}
      >
        <input name="vendor" required placeholder="Petpooja" className={field} aria-label="Which software" />
        <select name="mode" defaultValue="manual" className={field} aria-label="How it receives bills">
          {MODES.map((m) => <option key={m.key} value={m.key}>{m.label}</option>)}
        </select>
        <input name="url" placeholder="https://… (only for a URL)" className={`${field} sm:col-span-2`} aria-label="Address to send to" />
        <button
          type="submit" disabled={busy}
          className="pressable rounded-lg bg-[var(--action)] px-4 py-2 text-sm font-semibold text-[var(--on-action)] disabled:opacity-40 sm:col-span-2"
        >
          Add software
        </button>
      </form>
    </Card>
  );
}
