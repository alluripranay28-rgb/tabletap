'use client';

import { useMemo, useState } from 'react';
import { createClient } from '@/lib/supabase/client';

type EventRow = { key: string; label: string; target_roles: string[] };
type Config = { id: string; branch_id: string | null; event_key: string; target_role: string; is_enabled: boolean };

export function VoiceSettings({ branches, events, initial, initialMaster }: {
  initialMaster: boolean;
  branches: { id: string; name: string }[];
  events: EventRow[];
  initial: Config[];
}) {
  const client = useMemo(() => createClient(), []);
  const [rows, setRows] = useState(initial);
  const [branch, setBranch] = useState(branches[0]?.id ?? '');
  const [selection, setSelection] = useState('');
  const [enabled, setEnabled] = useState(true);
  const [master, setMaster] = useState(initialMaster);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');
  const choices = events.flatMap(e => e.target_roles.map(role => ({ value: e.key + '|' + role, label: e.label + ' — ' + role })));
  function load(b: string, s: string) {
    setBranch(b); setSelection(s); setStatus('');
    const [event, role] = s.split('|');
    const existing = rows.find(r => r.branch_id === b && r.event_key === event && r.target_role === role);
    const fallback = rows.find(r => !r.branch_id && r.event_key === event && r.target_role === role);
    const row = existing ?? fallback;
    setEnabled(row?.is_enabled ?? true);
  }
  async function save() {
    if (!branch || !selection || busy) return;
    const [event, role] = selection.split('|');
    if (!event || !role) return;
    setBusy(true); setStatus('');
    const { data, error } = await client.rpc('set_staff_voice_event', {
      p_branch: branch, p_event: event, p_role: role, p_enabled: enabled,
    });
    if (error || !data) setStatus(error?.message ?? 'Could not save.');
    else { setRows(old => [...old.filter(r => r.id !== data), { id: data, branch_id: branch, event_key: event, target_role: role, is_enabled: enabled }]); setStatus('Saved. Applies to new alerts.'); }
    setBusy(false);
  }
  async function toggleMaster() {
    setBusy(true); setStatus('');
    const { error } = await client.rpc('set_restaurant_voice_enabled', { p_enabled: !master });
    if (error) setStatus(error.message);
    else { setMaster(!master); setStatus('Saved. Applies to new alerts.'); }
    setBusy(false);
  }
  return <section className="surface rounded-xl border border-ink-200 p-5 space-y-3">
    <h2 className="font-semibold text-ink-900">Staff voice notifications</h2>
    <p className="text-sm text-ink-600">Turn spoken alerts on or off for your restaurant, or by branch, event and role. Staff choose their own language and volume.</p>
    <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={master} disabled={busy} onChange={() => void toggleMaster()} /> Restaurant voice notifications</label>
    <label className="block text-sm">Branch
      <select className="mt-1 block w-full rounded-md border border-ink-200 p-2" disabled={busy} value={branch} onChange={e => load(e.target.value, selection)}>
        {branches.map(b => <option key={b.id} value={b.id}>{b.name}</option>)}
      </select>
    </label>
    <label className="block text-sm">Event and recipient role
      <select className="mt-1 block w-full rounded-md border border-ink-200 p-2" disabled={busy} value={selection} onChange={e => load(branch, e.target.value)}>
        <option value="">Choose an event</option>
        {choices.map(c => <option key={c.value} value={c.value}>{c.label}</option>)}
      </select>
    </label>
    {selection && <>
      <label className="flex gap-2 text-sm items-center"><input type="checkbox" disabled={busy} checked={enabled} onChange={e => setEnabled(e.target.checked)} /> Enable spoken alert</label>
      <button type="button" className="rounded-md bg-ink-900 px-4 py-2 text-sm text-ink-50 disabled:opacity-50" disabled={busy || !branch} onClick={() => void save()}>{busy ? 'Saving…' : 'Save voice settings'}</button>
    </>}
    {status && <p role="status" className="text-sm">{status}</p>}
  </section>;
}
