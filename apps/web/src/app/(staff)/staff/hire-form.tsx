'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { Card } from '@/components/ui';

export type BranchOption = { id: string; name: string };

/** What each role is for, in the words a manager would use. */
const ROLES = [
  { value: 'waiter', label: 'Waiter', hint: 'Takes orders and serves a section' },
  { value: 'kitchen', label: 'Kitchen', hint: 'Works the ticket board' },
  { value: 'cashier', label: 'Cashier', hint: 'Issues bills and takes payment' },
  { value: 'manager', label: 'Manager', hint: 'Runs the floor; owner only' },
] as const;

type Props = {
  branches: BranchOption[];
  /** Owners may create a manager; a manager may not. */
  isOwner: boolean;
  onHired: (name: string, password: string) => void;
};

/**
 * Hiring somebody, on the owner's own screen.
 *
 * It is closed until asked for. This screen's daily work is looking after
 * the people already here, and a form for the rarer act sitting open above
 * that list would push it down every day for the sake of a few minutes a
 * month.
 *
 * The server decides what is allowed; this only declines to offer what it
 * knows will be refused, so a manager is not invited to fill in a form that
 * ends in "you cannot create a manager".
 */
export function HireForm({ branches, isOwner, onHired }: Props) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [role, setRole] = useState<string>('waiter');
  const [branchId, setBranchId] = useState<string>(branches[0]?.id ?? '');

  const offered = ROLES.filter((r) => isOwner || r.value !== 'manager');

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const response = await fetch('/api/staff/create', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ fullName, email, phone, role, branchId: branchId || null }),
      });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error ?? 'Could not add them.');

      onHired(body.name, body.password);
      if (body.auditWarning) window.alert(body.auditWarning);

      setFullName('');
      setEmail('');
      setPhone('');
      setOpen(false);
      // The list comes from v_staff_directory on the server, so the new
      // person appears only once that view is read again.
      router.refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not add them.');
    } finally {
      setBusy(false);
    }
  }

  if (!open) {
    return (
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="pressable w-full rounded-xl bg-[var(--action)] px-5 py-3 text-sm font-semibold text-[var(--on-action)]"
      >
        Add someone to the team
      </button>
    );
  }

  return (
    <Card title="Add someone to the team">
      <form onSubmit={submit} className="space-y-3">
        <Field label="Full name" value={fullName} onChange={setFullName} autoFocus required />
        <Field
          label="Email they will sign in with"
          value={email}
          onChange={setEmail}
          type="email"
          required
          hint="It does not have to be a mailbox they read — you hand them the password yourself."
        />
        <Field label="Phone (optional)" value={phone} onChange={setPhone} type="tel" />

        <label className="block text-sm">
          <span className="font-medium text-ink-800">Role</span>
          <select
            value={role}
            onChange={(e) => setRole(e.target.value)}
            className="mt-1 w-full rounded-lg border border-ink-300 surface px-3 py-2 text-sm"
          >
            {offered.map((r) => (
              <option key={r.value} value={r.value}>
                {r.label} — {r.hint}
              </option>
            ))}
          </select>
        </label>

        {branches.length > 0 && (
          <label className="block text-sm">
            <span className="font-medium text-ink-800">Branch</span>
            <select
              value={branchId}
              onChange={(e) => setBranchId(e.target.value)}
              className="mt-1 w-full rounded-lg border border-ink-300 surface px-3 py-2 text-sm"
            >
              {/* A waiter must have one — the server refuses without it,
                  because a waiter with no branch has no floor and no table
                  would ever be routed to them. The others may work across
                  every branch. */}
              {role !== 'waiter' && <option value="">Every branch</option>}
              {branches.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
            </select>
          </label>
        )}

        {error && (
          <p role="alert" className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">
            {error}
          </p>
        )}

        <p className="text-xs text-ink-500">
          They get a password shown once, here, for you to read out. They change it
          themselves from Your account.
        </p>

        <div className="flex gap-2">
          <button
            type="submit"
            disabled={busy}
            className="pressable rounded-lg bg-[var(--action)] px-4 py-2 text-sm font-semibold text-[var(--on-action)] disabled:opacity-60"
          >
            {busy ? 'Adding…' : 'Add them'}
          </button>
          <button
            type="button"
            onClick={() => {
              setOpen(false);
              setError(null);
            }}
            className="rounded-lg border border-ink-300 px-4 py-2 text-sm"
          >
            Cancel
          </button>
        </div>
      </form>
    </Card>
  );
}

function Field({
  label,
  value,
  onChange,
  type = 'text',
  hint,
  required,
  autoFocus,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  type?: string;
  hint?: string;
  required?: boolean;
  autoFocus?: boolean;
}) {
  return (
    <label className="block text-sm">
      <span className="font-medium text-ink-800">{label}</span>
      <input
        type={type}
        value={value}
        required={required}
        autoFocus={autoFocus}
        onChange={(e) => onChange(e.target.value)}
        className="mt-1 w-full rounded-lg border border-ink-300 surface px-3 py-2 text-sm"
      />
      {hint && <span className="mt-1 block text-xs text-ink-500">{hint}</span>}
    </label>
  );
}
