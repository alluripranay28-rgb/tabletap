'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import type { BranchRow, WhatsAppConnectionRow } from './types';

/**
 * A restaurant connecting its own WhatsApp Business account.
 *
 * Deliberately not in the platform console. A restaurant that wants WhatsApp
 * brings its own Meta app, its own number and its own bill from Meta; asking
 * it to send credentials to us so that we can paste them in for it is both
 * slower and worse. This screen writes them through a server route that
 * seals the token before it is stored and asks Meta whether the credentials
 * work before claiming they do.
 *
 * It is also optional, and says so. A restaurant that never opens this loses
 * nothing: orders, kitchen, billing and payments do not touch WhatsApp.
 */

type Props = {
  branches: BranchRow[];
  connections: WhatsAppConnectionRow[];
  canEdit: boolean;
};

const STATUS_TONE: Record<string, string> = {
  connected: 'bg-green-50 text-green-900 ring-green-200',
  error: 'bg-red-50 text-red-900 ring-red-200',
  token_expired: 'bg-amber-50 text-amber-900 ring-amber-200',
  revoked: 'bg-red-50 text-red-900 ring-red-200',
  pending: 'bg-amber-50 text-amber-900 ring-amber-200',
  disconnected: 'bg-neutral-50 text-neutral-600 ring-neutral-200',
};

const STATUS_WORD: Record<string, string> = {
  connected: 'Connected',
  error: 'Not working',
  token_expired: 'Token expired',
  revoked: 'Revoked by Meta',
  pending: 'Finishing',
  disconnected: 'Not connected',
};

export function WhatsAppConnection({ branches, connections, canEdit }: Props) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  const live = connections.find((c) => c.connection_status === 'connected' && c.has_token) ?? connections[0] ?? null;
  const status = live?.connection_status ?? 'disconnected';

  const [form, setForm] = useState({
    branchId: branches[0]?.id ?? '',
    wabaId: '',
    phoneNumberId: '',
    accessToken: '',
    appSecret: '',
    webhookVerifyToken: '',
  });

  async function connect(e: React.FormEvent) {
    e.preventDefault();
    setProblem(null);
    setDone(null);
    setBusy(true);
    try {
      const response = await fetch('/api/whatsapp/connect', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          branchId: branches.length > 1 ? form.branchId : (branches[0]?.id ?? null),
          wabaId: form.wabaId,
          phoneNumberId: form.phoneNumberId,
          accessToken: form.accessToken,
          appSecret: form.appSecret || undefined,
          webhookVerifyToken: form.webhookVerifyToken || undefined,
        }),
      });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error ?? 'Could not connect.');
      setDone(
        `Connected${body.displayPhoneNumber ? ` on ${body.displayPhoneNumber}` : ''}. ` +
          'Messages still only go out when you switch them on below.',
      );
      // The token is gone from this page the moment it is stored.
      setForm((f) => ({ ...f, accessToken: '', appSecret: '', webhookVerifyToken: '' }));
      setOpen(false);
      router.refresh();
    } catch (err) {
      setProblem(err instanceof Error ? err.message : 'Could not connect.');
    } finally {
      setBusy(false);
    }
  }

  async function disconnect() {
    if (!window.confirm('Disconnect WhatsApp? Messages stop going out. Your message history is kept.')) return;
    setBusy(true);
    setProblem(null);
    try {
      const response = await fetch('/api/whatsapp/connect', { method: 'DELETE' });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error ?? 'Could not disconnect.');
      setDone('Disconnected.');
      router.refresh();
    } catch (err) {
      setProblem(err instanceof Error ? err.message : 'Could not disconnect.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="rounded-2xl border border-neutral-200 bg-white p-5 shadow-sm sm:p-6">
      <header className="mb-4 flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold text-neutral-900">WhatsApp account</h2>
          <p className="mt-1 max-w-prose text-sm text-neutral-500">
            Optional. Connect your own WhatsApp Business account to send order and bill updates
            to guests. Everything else in TableTap works without it.
          </p>
        </div>
        <span
          className={`shrink-0 rounded-full px-3 py-1 text-xs font-medium ring-1 transition-colors
                      ${STATUS_TONE[status] ?? STATUS_TONE.disconnected}`}
        >
          {STATUS_WORD[status] ?? status}
        </span>
      </header>

      {live && live.has_token ? (
        <div className="rounded-xl border border-neutral-200 bg-neutral-50 p-4">
          <p className="text-sm font-medium text-neutral-900">
            {live.display_phone_number ?? 'Number not reported'}
          </p>
          {live.business_name ? (
            <p className="text-sm text-neutral-500">{live.business_name}</p>
          ) : null}
          <p className="mt-1 text-xs text-neutral-400">
            {live.last_verified_at
              ? `Last checked ${new Date(live.last_verified_at).toLocaleString('en-IN')}`
              : 'Not checked yet'}
            {live.failed_last_24h > 0 ? ` · ${live.failed_last_24h} failed in the last 24 hours` : ''}
          </p>
          {live.last_error_code ? (
            <p className="mt-2 rounded-lg bg-red-50 px-3 py-2 text-xs text-red-800">
              Meta reported error {live.last_error_code}. Reconnect with a fresh token.
            </p>
          ) : null}

          {canEdit ? (
            <div className="mt-3 flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => setOpen((v) => !v)}
                className="rounded-lg border border-neutral-300 bg-white px-3 py-1.5 text-sm
                           transition-colors hover:bg-neutral-100"
              >
                Replace credentials
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={disconnect}
                className="rounded-lg border border-red-200 bg-white px-3 py-1.5 text-sm text-red-700
                           transition-colors hover:bg-red-50 disabled:opacity-50"
              >
                Disconnect
              </button>
            </div>
          ) : null}
        </div>
      ) : canEdit ? (
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          className="rounded-lg bg-neutral-900 px-4 py-2 text-sm font-medium text-white
                     transition-colors hover:bg-neutral-800"
        >
          {open ? 'Cancel' : 'Connect WhatsApp'}
        </button>
      ) : (
        <p className="text-sm text-neutral-500">Ask an owner to connect an account.</p>
      )}

      {done ? (
        <p role="status" className="mt-3 rounded-lg bg-green-50 px-3 py-2 text-sm text-green-900
                                     motion-safe:animate-[fadeIn_200ms_ease-out]">
          {done}
        </p>
      ) : null}
      {problem ? (
        <p role="alert" className="mt-3 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-800">
          {problem}
        </p>
      ) : null}

      {open && canEdit ? (
        <form onSubmit={connect} className="mt-4 space-y-3 border-t border-neutral-200 pt-4
                                            motion-safe:animate-[fadeIn_200ms_ease-out]">
          <p className="text-xs leading-relaxed text-neutral-500">
            From your Meta app at{' '}
            <span className="font-medium text-neutral-700">developers.facebook.com</span> → WhatsApp →
            API Setup. Use a permanent System User token; a temporary one stops working in 24 hours.
            We check these with Meta before saving, and the token is encrypted — nobody here can read
            it back, including you.
          </p>

          {branches.length > 1 ? (
            <Field label="Branch">
              <select
                value={form.branchId}
                onChange={(e) => setForm((f) => ({ ...f, branchId: e.target.value }))}
                className="w-full rounded-lg border border-neutral-200 px-3 py-2 text-sm
                           outline-none transition-shadow focus:ring-2 focus:ring-neutral-900"
              >
                {branches.map((b) => (
                  <option key={b.id} value={b.id}>{b.name}</option>
                ))}
              </select>
            </Field>
          ) : null}

          <Field label="WhatsApp Business Account ID" hint="A long number, on the API Setup page.">
            <Input value={form.wabaId} onChange={(v) => setForm((f) => ({ ...f, wabaId: v }))} required />
          </Field>
          <Field label="Phone number ID" hint="Not the phone number itself — the ID beside it.">
            <Input value={form.phoneNumberId} onChange={(v) => setForm((f) => ({ ...f, phoneNumberId: v }))} required />
          </Field>
          <Field label="Permanent access token">
            <Input value={form.accessToken} onChange={(v) => setForm((f) => ({ ...f, accessToken: v }))} required secret />
          </Field>
          <details className="rounded-lg border border-neutral-200 p-3">
            <summary className="cursor-pointer text-sm text-neutral-700">
              Webhook details (only if you want delivery receipts)
            </summary>
            <div className="mt-3 space-y-3">
              <Field label="App secret">
                <Input value={form.appSecret} onChange={(v) => setForm((f) => ({ ...f, appSecret: v }))} secret />
              </Field>
              <Field label="Webhook verify token" hint="Any phrase you choose; Meta asks for it back.">
                <Input value={form.webhookVerifyToken} onChange={(v) => setForm((f) => ({ ...f, webhookVerifyToken: v }))} />
              </Field>
            </div>
          </details>

          <button
            type="submit"
            disabled={busy}
            className="w-full rounded-lg bg-neutral-900 px-4 py-2 text-sm font-medium text-white
                       transition-colors hover:bg-neutral-800 disabled:opacity-50 sm:w-auto"
          >
            {busy ? 'Checking with Meta…' : 'Check and connect'}
          </button>
        </form>
      ) : null}
    </section>
  );
}

function Field({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <label className="block">
      <span className="block text-sm text-neutral-700">{label}</span>
      {hint ? <span className="mb-1 block text-xs text-neutral-400">{hint}</span> : null}
      <span className="mt-1 block">{children}</span>
    </label>
  );
}

function Input({
  value, onChange, required, secret,
}: {
  value: string;
  onChange: (v: string) => void;
  required?: boolean;
  secret?: boolean;
}) {
  return (
    <input
      type={secret ? 'password' : 'text'}
      value={value}
      required={required}
      autoComplete="off"
      spellCheck={false}
      onChange={(e) => onChange(e.target.value)}
      className="w-full rounded-lg border border-neutral-200 px-3 py-2 font-mono text-sm
                 outline-none transition-shadow focus:ring-2 focus:ring-neutral-900"
    />
  );
}
