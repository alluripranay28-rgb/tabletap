'use client';

import { useMemo, useState } from 'react';
import { createClient } from '@/lib/supabase/client';

type EventRow = { key: string; label: string; target_roles: string[] };
type Config = { id: string; branch_id: string | null; event_key: string; target_role: string; is_enabled: boolean; language: string; volume: number; message_template: string };

export function VoiceSettings({ restaurantId, branches, events, initial }: {
  restaurantId: string;
  branches: { id: string; name: string }[];
  events: EventRow[];
  initial: Config[];
}) {
  const client = useMemo(() => createClient(), []);
  const [rows, setRows] = useState(initial);
  const [branch, setBranch] = useState(branches[0]?.id ?? '');
  const [selection, setSelection] = useState('');
  const [enabled, setEnabled] = useState(true);
  const [language, setLanguage] = useState('en');
  const [volume, setVolume] = useState(1);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');
  const choices = events.flatMap(e => e.target_roles.map(role => ({ value: e.key + '|' + role, label: e.label + ' — ' + role })));
  function load(b: string, s: string) {
    setBranch(b); setSelection(s); setStatus('');
    const [event, role] = s.split('|');
    const existing = rows.find(r => r.branch_id === b && r.event_key === event && r.target_role === role);
    const fallback = rows.find(r => !r.branch_id && r.event_key === event && r.target_role === role);
    const row = existing ?? fallback;
    setEnabled(row?.is_enabled ?? true); setLanguage(row?.language ?? 'en');
    setVolume(Number(row?.volume ?? 1)); setMessage(row?.message_template ?? '');
  }
  async function save() {
    if (!branch || !selection || busy) return;
    setBusy(true); setStatus('');
    const [event, role] = selection.split('|');
    const { data, error } = await client.from('voice_notification_configs').upsert({
      restaurant_id: restaurantId, branch_id: branch, event_key: event, target_role: role,
      is_enabled: enabled, language, volume, message_template: message.trim(), delivery_mode: 'tts',
    }, { onConflict: 'restaurant_id,branch_id,event_key,target_role' }).select('id,branch_id,event_key,target_role,is_enabled,language,volume,message_template').single();
    if (error || !data) setStatus(error?.message ?? 'Could not save.');
    else { setRows(old => [...old.filter(r => r.id !== data.id), data as Config]); setStatus('Saved. Applies to new alerts.'); }
    setBusy(false);
  }
  return <section className="surface rounded-xl border border-ink-200 p-5 space-y-3">
    <h2 className="font-semibold text-ink-900">Staff voice notifications</h2>
    <p className="text-sm text-ink-600">Configure spoken alerts for each event and role. Recorded voice library clips are used by default; custom text uses device speech when available.</p>
    <label className="block text-sm">Branch
      <select className="mt-1 block w-full rounded-md border border-ink-200 p-2" value={branch} onChange={e => load(e.target.value, selection)}>
        {branches.map(b => <option key={b.id} value={b.id}>{b.name}</option>)}
      </select>
    </label>
    <label className="block text-sm">Event and recipient role
      <select className="mt-1 block w-full rounded-md border border-ink-200 p-2" value={selection} onChange={e => load(branch, e.target.value)}>
        <option value="">Choose an event</option>
        {choices.map(c => <option key={c.value} value={c.value}>{c.label}</option>)}
      </select>
    </label>
    {selection && <>
      <label className="flex gap-2 text-sm items-center"><input type="checkbox" checked={enabled} onChange={e => setEnabled(e.target.checked)} /> Enable spoken alert</label>
      <label className="block text-sm">Language
        <select className="mt-1 block w-full rounded-md border border-ink-200 p-2" value={language} onChange={e => setLanguage(e.target.value)}>
          <option value="en">English</option><option value="te">Telugu</option><option value="hi">Hindi</option>
        </select>
      </label>
      <label className="block text-sm">Volume: {Math.round(volume * 100)}%
        <input className="block w-full" type="range" min="0" max="1" step="0.05" value={volume} onChange={e => setVolume(Number(e.target.value))} />
      </label>
      <label className="block text-sm">Custom message (optional)
        <textarea className="mt-1 block w-full rounded-md border border-ink-200 p-2" rows={2} maxLength={250} value={message} onChange={e => setMessage(e.target.value)} placeholder="Table {{table_number}}, food is ready. Please serve." />
      </label>
      <button type="button" className="rounded-md bg-ink-900 px-4 py-2 text-sm text-ink-50 disabled:opacity-50" disabled={busy || !branch} onClick={() => void save()}>{busy ? 'Saving…' : 'Save voice settings'}</button>
    </>}
    {status && <p role="status" className="text-sm">{status}</p>}
  </section>;
}
