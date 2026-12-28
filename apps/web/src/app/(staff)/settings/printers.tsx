'use client';
import { AndroidPrinterSetup } from '@/components/android-printer-setup';

import { useCallback, useEffect, useState } from 'react';
import { createClient } from '@/lib/supabase/client';
import { Card, EmptyState, Pill } from '@/components/ui';

export type AgentRow = {
  id: string; branch_id: string; name: string; platform: string;
  agent_version: string | null; api_key_prefix: string; status: string;
  last_heartbeat_at: string | null; last_error: string | null; is_active: boolean;
  is_live: boolean; waiting: number; failed_today: number;
};
export type PrinterRow = {
  id: string; branch_id: string; agent_id: string | null; name: string;
  purpose: string; connection: string; paper_width: string; is_active: boolean;
  fallback_printer_id: string | null; last_test_at: string | null; last_test_result: string | null;
};

const PURPOSES = ['kitchen', 'billing', 'both', 'reports'] as const;
const CONNECTIONS = ['usb', 'bluetooth', 'wifi', 'lan', 'system'] as const;
const field =
  'rounded-lg border border-ink-300 surface px-3 py-2 text-sm text-ink-900 outline-none focus:border-ink-500';

/**
 * Printers and the agents that drive them.
 *
 * The agent is a program on a PC or Android box next to the printer. It has
 * no Supabase user, so it carries an API key — and the key is shown exactly
 * once, here, because only its hash is stored and nobody can recover it
 * afterwards. That is worth the inconvenience: a key that can be read back
 * out of a settings screen is a key that leaks with the screen.
 */
export function Printers({
  agents: initialAgents,
  printers: initialPrinters,
  branches,
  branchId,
  restaurantId,
}: {
  agents: AgentRow[];
  printers: PrinterRow[];
  branches: { id: string; name: string }[];
  branchId: string | null;
  restaurantId: string;
}) {
  const [supabase] = useState(createClient);
  const [agents, setAgents] = useState(initialAgents);
  const [printers, setPrinters] = useState(initialPrinters);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [freshKey, setFreshKey] = useState<{ name: string; key: string } | null>(null);

  // An owner has no branch of their own — branch_id is null by design and
  // means "all of them" — but an agent belongs to one specific counter. So
  // ask, unless there is only one branch to mean.
  const [branch, setBranch] = useState(branchId ?? (branches.length === 1 ? branches[0]!.id : ''));
  const mustPick = !branchId && branches.length > 1;

  const refresh = useCallback(async () => {
    const [a, p] = await Promise.all([
      supabase.from('v_print_agents').select('*').order('name'),
      supabase.from('printers').select('*').order('name'),
    ]);
    if (a.data) setAgents(a.data as AgentRow[]);
    if (p.data) setPrinters(p.data as PrinterRow[]);
  }, [supabase]);

  // Whether an agent is actually there is the question this screen exists to
  // answer, and it changes without anyone touching the page.
  useEffect(() => {
    const t = setInterval(() => void refresh(), 30_000);
    return () => clearInterval(t);
  }, [refresh]);

  return (
    <Card title="Printers">
      <AndroidPrinterSetup kind="kitchen"/>
      <AndroidPrinterSetup kind="billing"/>
      {error && <p role="alert" className="mb-3 rounded-md bg-err-tint px-3 py-2 text-sm text-err">{error}</p>}
      {note && <p role="status" className="mb-3 rounded-md bg-ok-tint px-3 py-2 text-sm text-ok">{note}</p>}

      {freshKey && (
        <div className="animate-rise mb-4 rounded-lg border border-warn-soft bg-warn-tint p-3">
          <p className="text-sm font-semibold text-warn">
            Copy this key now — it is not shown again
          </p>
          <p className="mt-1 text-xs text-warn">
            Paste it into the print agent on <strong>{freshKey.name}</strong>. We keep only a
            one-way hash of it, so it cannot be looked up later; if it is lost, make a new agent.
          </p>
          <code className="mt-2 block select-all break-all surface rounded px-2 py-1.5 font-mono text-sm text-ink-900">
            {freshKey.key}
          </code>
          <button
            type="button" onClick={() => setFreshKey(null)}
            className="pressable mt-2 rounded-lg border border-warn-soft px-3 py-1.5 text-xs font-medium text-warn"
          >
            I have copied it
          </button>
        </div>
      )}

      <h3 className="text-xs font-semibold uppercase tracking-wide text-ink-500">Print agents</h3>
      {agents.length === 0 ? (
        <EmptyState
          title="No print agent yet"
          body="A print agent is a small program on the PC or tablet next to your printer. Add one here to get its key."
        />
      ) : (
        <ul className="mt-2 divide-y divide-ink-100">
          {agents.map((a) => (
            <li key={a.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2">
              <span className="font-medium text-ink-900">{a.name}</span>
              <span className="text-xs text-ink-500">{a.platform}{a.agent_version ? ` · v${a.agent_version}` : ''}</span>
              {/* Derived from the heartbeat, not from what the agent last
                  claimed: an agent whose PC was switched off still has
                  'online' sitting in its row. */}
              <Pill tone={a.is_live ? 'success' : 'warn'}>{a.is_live ? 'live' : 'not responding'}</Pill>
              {a.waiting > 0 && <span className="text-xs tabular text-ink-600">{a.waiting} waiting</span>}
              {a.failed_today > 0 && (
                <span className="text-xs tabular text-err">{a.failed_today} failed today</span>
              )}
              <code className="ml-auto font-mono text-xs text-ink-400">{a.api_key_prefix}…</code>
              {a.last_error && <p className="w-full text-xs text-err">{a.last_error}</p>}
            </li>
          ))}
        </ul>
      )}

      <form
        className="mt-3 grid gap-2 sm:grid-cols-4"
        onSubmit={(e) => {
          e.preventDefault();
          const f = new FormData(e.currentTarget);
          const name = String(f.get('name') ?? '').trim();
          const form = e.currentTarget;
          if (!name || !branch) return;
          void (async () => {
            setBusy(true); setError(null); setNote(null);
            const { data, error: failure } = await supabase.rpc('register_print_agent', {
              p_branch_id: branch,
              p_name: name,
              p_platform: String(f.get('platform') ?? 'windows'),
            });
            if (failure) setError(failure.message);
            else {
              const r = data as { api_key: string };
              // Shown once, deliberately.
              setFreshKey({ name, key: r.api_key });
              await refresh();
              form.reset();
            }
            setBusy(false);
          })();
        }}
      >
        {mustPick && (
          <select
            value={branch} onChange={(e) => setBranch(e.target.value)}
            className={`${field} sm:col-span-2`} aria-label="Which branch"
          >
            <option value="">Which branch?</option>
            {branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
          </select>
        )}
        <input name="name" required placeholder="Counter PC" className={`${field} sm:col-span-2`} aria-label="Agent name" />
        <select name="platform" defaultValue="windows" className={field} aria-label="Platform">
          {['windows', 'macos', 'linux', 'android'].map((p) => <option key={p} value={p}>{p}</option>)}
        </select>
        <button
          type="submit" disabled={busy || !branch}
          className="pressable rounded-lg bg-[var(--action)] px-4 py-2 text-sm font-semibold text-[var(--on-action)] disabled:opacity-40"
        >
          Add agent
        </button>
      </form>

      <h3 className="mt-6 text-xs font-semibold uppercase tracking-wide text-ink-500">Printers</h3>
      {printers.length === 0 ? (
        <EmptyState title="No printers" body="Add a printer and say what it prints: kitchen dockets, bills, or both." />
      ) : (
        <ul className="mt-2 divide-y divide-ink-100">
          {printers.map((p) => (
            <li key={p.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2">
              <span className="font-medium text-ink-900">{p.name}</span>
              <span className="text-xs text-ink-500">{p.purpose} · {p.connection} · {p.paper_width.replace('mm', '')}mm</span>
              {p.fallback_printer_id && (
                <span className="text-xs text-ink-500">
                  falls back to {printers.find((x) => x.id === p.fallback_printer_id)?.name ?? 'another printer'}
                </span>
              )}
              {p.last_test_result && (
                <Pill tone={p.last_test_result === 'ok' ? 'success' : 'danger'}>{p.last_test_result}</Pill>
              )}
              <button
                type="button" disabled={busy}
                onClick={() => {
                  void (async () => {
                    setBusy(true); setError(null); setNote(null);
                    const { data, error: failure } = await supabase.rpc('queue_print_job', {
                      p_branch_id: p.branch_id,
                      p_document_kind: p.purpose === 'billing' ? 'bill' : 'kot',
                      p_payload: `*** TableTap test ***\n${p.name}\n${new Date().toLocaleString('en-IN')}\n`,
                    });
                    if (failure) setError(failure.message);
                    else {
                      const r = data as { queued: boolean; reason?: string };
                      if (!r.queued) setError(r.reason ?? 'Could not queue it.');
                      else { await refresh(); setNote(`Test page sent to ${p.name}.`); }
                    }
                    setBusy(false);
                  })();
                }}
                className="pressable ml-auto rounded-lg border border-ink-300 px-3 py-1.5 text-sm font-medium text-ink-800 disabled:opacity-40"
              >
                Print a test page
              </button>
            </li>
          ))}
        </ul>
      )}

      <form
        className="mt-3 grid gap-2 sm:grid-cols-4"
        onSubmit={(e) => {
          e.preventDefault();
          const f = new FormData(e.currentTarget);
          const name = String(f.get('name') ?? '').trim();
          const agentId = String(f.get('agent') ?? '');
          const form = e.currentTarget;
          if (!name || !agentId) return;
          const owner = agents.find((a) => a.id === agentId);
          if (!owner) return;
          void (async () => {
            setBusy(true); setError(null); setNote(null);
            // The printer belongs to the agent's branch, not to whatever the
            // signed-in person's branch happens to be.
            const { error: failure } = await supabase.from('printers').insert({
              restaurant_id: restaurantId,
              branch_id: owner.branch_id,
              agent_id: agentId,
              name,
              purpose: String(f.get('purpose') ?? 'both'),
              connection: String(f.get('connection') ?? 'usb'),
            });
            if (failure) setError(failure.message);
            else { await refresh(); setNote('Printer added. Send it a test page.'); form.reset(); }
            setBusy(false);
          })();
        }}
      >
        <input name="name" required placeholder="Kitchen 80mm" className={`${field} sm:col-span-2`} aria-label="Printer name" />
        <select name="agent" className={field} aria-label="Which agent drives it" defaultValue="">
          <option value="">Which agent?</option>
          {agents.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
        </select>
        <select name="purpose" defaultValue="both" className={field} aria-label="What it prints">
          {PURPOSES.map((p) => <option key={p} value={p}>{p}</option>)}
        </select>
        <select name="connection" defaultValue="usb" className={field} aria-label="How it is connected">
          {CONNECTIONS.map((c) => <option key={c} value={c}>{c}</option>)}
        </select>
        <button
          type="submit" disabled={busy || agents.length === 0}
          className="pressable rounded-lg bg-[var(--action)] px-4 py-2 text-sm font-semibold text-[var(--on-action)] disabled:opacity-40 sm:col-span-3"
        >
          Add printer
        </button>
      </form>
    </Card>
  );
}
