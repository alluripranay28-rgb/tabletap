'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { formatBasisPoints, formatPaise, parseRupeesToPaise } from '@tabletap/shared';
import { createClient } from '@/lib/supabase/client';
import { Card, Money, Pill } from '@/components/ui';
import type { DirectoryRow, PermissionRow } from './types';
import { canResetStaffPassword } from '@/lib/staff-password-reset';
import { HireForm, type BranchOption } from './hire-form';

type Props = {
  initialRows: DirectoryRow[];
  catalogue: PermissionRow[];
  selfStaffId: string;
  isOwner: boolean;
  myRole: DirectoryRow['role'];
  myPermissions: string[];
  branches: BranchOption[];
};

export function StaffDirectory({ initialRows, catalogue, selfStaffId, isOwner, myRole, myPermissions, branches }: Props) {
  // A temporary password, held only long enough to be read out loud. It is
  // never stored and never sent again: closing this clears it, and asking
  // twice produces a different one. The alternative — emailing it — is the
  // path that already exists at /reset and is not what this is for.
  const [handover, setHandover] = useState<{ name: string; password: string; hired?: boolean; auditWarning?: string } | null>(null);
  const [resetting, setResetting] = useState<string | null>(null);
  const [message, setMessage] = useState<{ tone: 'ok' | 'bad'; text: string } | null>(null);

  const resetLock = useRef(false);
  const handoverRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (handover) handoverRef.current?.focus();
  }, [handover]);

  const resetPassword = useCallback(async (row: DirectoryRow) => {
    if (resetLock.current || handover) return;
    if (!window.confirm(`Reset the password for ${row.full_name}? Their existing password will no longer work. A new password will be shown once.`)) return;
    resetLock.current = true;
    setResetting(row.staff_id);
    setMessage(null);
    try {
      const response = await fetch('/api/staff/reset-password', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ staffId: row.staff_id }),
      });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error ?? 'Could not reset the password.');
      if (typeof body.password !== 'string' || typeof body.name !== 'string')
        throw new Error('The reset response was incomplete. Contact support before trying again.');
      setHandover({ name: body.name, password: body.password, auditWarning: body.auditWarning });
    } catch (e) {
      window.alert(e instanceof Error ? e.message : 'Could not reset the password.');
    } finally {
      resetLock.current = false;
      setResetting(null);
    }
  }, [handover]);

  const supabase = useMemo(() => createClient(), []);
  const [rows, setRows] = useState(initialRows);

  // Hiring somebody calls router.refresh(), which re-renders this component
  // with a fresh directory from the server — but `rows` was seeded from the
  // prop once and would keep showing the team as it stood before the hire,
  // so the new person stayed invisible until a full reload. This is React's
  // own answer to that: notice the prop is a different array and take it.
  // The server is the authority on who works here, so adopting its list
  // wholesale is right, not merely convenient.
  const [lastFromServer, setLastFromServer] = useState(initialRows);
  if (lastFromServer !== initialRows) {
    setLastFromServer(initialRows);
    setRows(initialRows);
  }
  const [open, setOpen] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const refresh = useCallback(async () => {
    const { data } = await supabase
      .from('v_staff_directory')
      .select('*')
      .order('is_active', { ascending: false })
      .order('full_name');
    if (data) setRows(data as DirectoryRow[]);
  }, [supabase]);

  /**
   * Every write on this screen goes through an RPC, unlike the menu editor,
   * because each one has a rule the policy cannot express: a ceiling is
   * owner-only and never your own, a permission cannot be granted by someone
   * who lacks it, and the last owner cannot be switched off.
   */
  const call = useCallback(
    async (fn: string, args: Record<string, unknown>, success: string) => {
      setBusy(true);
      setMessage(null);
      const { data, error } = await supabase.rpc(fn, args);
      if (error) {
        setMessage({ tone: 'bad', text: error.message });
      } else if (data && typeof data === 'object' && 'blocked' in data) {
        // Not a failure: a refusal the caller is meant to act on.
        setMessage({ tone: 'bad', text: String((data as { message?: string }).message ?? 'Refused.') });
        await refresh();
      } else {
        setMessage({ tone: 'ok', text: success });
        await refresh();
      }
      setBusy(false);
    },
    [supabase, refresh],
  );

  const onDuty = rows.filter((r) => r.is_on_duty).length;

  return (
    <div id="staff-directory" className="space-y-4">
      <header className="flex flex-wrap items-baseline justify-between gap-2">
        <h1 className="text-[22px] font-bold">Staff</h1>
        <p className="text-sm text-ink-500">
          {rows.filter((r) => r.is_active).length} active · {onDuty} on duty
        </p>
      </header>

      {message ? (
        <p
          role="alert"
          className={`rounded-md px-3 py-2 text-sm ${
            message.tone === 'ok' ? 'bg-ok-tint text-ok' : 'bg-err-tint text-err'
          }`}
        >
          {message.text}
        </p>
      ) : null}

      {!isOwner ? (
        <p className="rounded-md bg-warn-tint px-3 py-2 text-sm text-warn">
          Spending limits are set by an owner. You can change roles, contact details and
          permissions you hold yourself.
        </p>
      ) : null}

      {handover ? (
        <div
          ref={handoverRef}
          tabIndex={-1}
          className="mb-3 rounded-lg border border-ok-soft bg-ok-tint p-3
                     motion-safe:animate-[fadeIn_200ms_ease-out]"
        >
          <p role="status" className="text-sm text-ok">
            {handover.hired ? 'First password for ' : 'New password for '}
            <span className="font-medium">{handover.name}</span>:
          </p>
          <p className="mt-1 font-mono text-lg tracking-tight text-ok">{handover.password}</p>
          <p className="mt-1 text-xs text-ok">
            Read it to them now — it is not shown again. Ask them to change it once they are in.
          </p>
          {handover.auditWarning ? <p role="alert" className="mt-2 text-sm text-warn">{handover.auditWarning}</p> : null}
          <button
            type="button"
            onClick={() => setHandover(null)}
            className="mt-2 rounded-md border border-ok-soft surface px-3 py-1 text-xs
                       transition-colors hover:bg-ok-soft"
          >
            Done
          </button>
        </div>
      ) : null}

      <HireForm
        branches={branches}
        isOwner={isOwner}
        onHired={(name, password) => setHandover({ name, password, hired: true })}
      />

      <ul className="space-y-2">
        {rows.map((row) => (
          <li key={row.staff_id} className="rounded-lg border border-ink-200">
            <div className="flex flex-wrap items-center gap-3 p-3">
              <button
                type="button"
                onClick={() => setOpen((v) => (v === row.staff_id ? null : row.staff_id))}
                className="min-w-0 flex-1 text-left"
                aria-expanded={open === row.staff_id}
              >
                <span className="font-medium">{row.full_name}</span>
                {row.staff_id === selfStaffId ? (
                  <span className="ml-2 text-xs text-ink-400">(you)</span>
                ) : null}
                <span className="ml-2 text-sm capitalize text-ink-500">{row.role}</span>
                {row.branch_name ? (
                  <span className="ml-2 text-xs text-ink-400">{row.branch_name}</span>
                ) : null}
              </button>

              {row.is_on_duty ? <Pill tone="success">On duty</Pill> : null}
              {row.live_tables > 0 ? (
                <Pill tone="info">
                  {row.live_tables} table{row.live_tables === 1 ? '' : 's'}
                </Pill>
              ) : null}
              {!row.can_sign_in ? <Pill tone="warn">No login</Pill> : null}
              {!row.is_active ? <Pill tone="neutral">Inactive</Pill> : null}

              {row.staff_id !== selfStaffId ? (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() =>
                    call(
                      'set_staff_active',
                      { p_staff_id: row.staff_id, p_active: !row.is_active },
                      row.is_active ? `${row.full_name} deactivated.` : `${row.full_name} is back.`,
                    )
                  }
                  className="rounded-md border border-ink-300 px-3 py-1.5 text-sm disabled:opacity-40"
                >
                  {row.is_active ? 'Deactivate' : 'Reactivate'}
                </button>
              ) : null}

              {/* Only where it can work: the person has a sign-in, is not
                  you, and is not an owner. The server checks all of this
                  again and also checks seniority — this is just not
                  offering a button that would be refused. */}
              {row.staff_id !== selfStaffId && row.can_sign_in && canResetStaffPassword(myRole, row.role) ? (
                <button
                  type="button"
                  disabled={resetting !== null || handover !== null}
                  onClick={() => resetPassword(row)}
                  className="rounded-md border border-ink-300 px-3 py-1.5 text-sm
                             transition-colors hover:bg-ink-50 disabled:opacity-40"
                >
                  {resetting === row.staff_id ? 'Resetting…' : 'Reset password'}
                </button>
              ) : null}
            </div>

            {open === row.staff_id ? (
              <div className="space-y-4 border-t border-ink-200 p-3">
                <Ceilings row={row} isOwner={isOwner} isSelf={row.staff_id === selfStaffId} busy={busy} onSet={call} />
                <PermissionGrid
                  row={row}
                  catalogue={catalogue}
                  myPermissions={myPermissions}
                  isOwner={isOwner}
                  busy={busy}
                  onSet={call}
                />
              </div>
            ) : null}
          </li>
        ))}
      </ul>
    </div>
  );
}

/**
 * The four ceilings, shown together because they are one decision: how much
 * of the restaurant's money this person may give away before an owner has to
 * look. A blank is not zero — it means no authority at all, and the action
 * raises an approval instead.
 */
function Ceilings({
  row,
  isOwner,
  isSelf,
  busy,
  onSet,
}: {
  row: DirectoryRow;
  isOwner: boolean;
  isSelf: boolean;
  busy: boolean;
  onSet: (fn: string, args: Record<string, unknown>, success: string) => void;
}) {
  const [discountPct, setDiscountPct] = useState(
    row.max_discount_bp === null ? '' : String(row.max_discount_bp / 100),
  );
  const [discount, setDiscount] = useState(
    row.max_discount_paise === null ? '' : formatPaise(row.max_discount_paise, { symbol: false }),
  );
  const [comp, setComp] = useState(
    row.max_complimentary_paise === null ? '' : formatPaise(row.max_complimentary_paise, { symbol: false }),
  );
  const [refund, setRefund] = useState(
    row.max_refund_paise === null ? '' : formatPaise(row.max_refund_paise, { symbol: false }),
  );
  const [problem, setProblem] = useState<string | null>(null);

  if (row.role === 'owner') {
    return (
      <Card title="Spending limits">
        <p className="text-sm text-ink-500">
          An owner has no ceiling — they are who the ceilings escalate to.
        </p>
      </Card>
    );
  }

  const locked = !isOwner || isSelf;

  return (
    <Card title="Spending limits">
      {locked ? (
        <dl className="grid grid-cols-2 gap-2 text-sm sm:grid-cols-4">
          <Limit label="Discount %" value={row.max_discount_bp === null ? null : formatBasisPoints(row.max_discount_bp)} />
          <Limit label="Discount cap" value={row.max_discount_paise} money />
          <Limit label="On the house" value={row.max_complimentary_paise} money />
          <Limit label="Refund" value={row.max_refund_paise} money />
        </dl>
      ) : (
        <form
          className="space-y-2"
          onSubmit={(e) => {
            e.preventDefault();
            // A blank field means no authority, which is null rather than 0:
            // the database's own checks forbid a zero ceiling, and a zero
            // would read as "may give away nothing" rather than "must ask".
            const toPaise = (raw: string) => {
              if (!raw.trim()) return null;
              return parseRupeesToPaise(raw);
            };
            const bp = discountPct.trim() ? Math.round(Number(discountPct) * 100) : null;
            const d = toPaise(discount);
            const c = toPaise(comp);
            const r = toPaise(refund);

            if (
              (discountPct.trim() && (!Number.isFinite(bp) || bp === null || bp < 1 || bp > 10000)) ||
              (discount.trim() && d === null) ||
              (comp.trim() && c === null) ||
              (refund.trim() && r === null)
            ) {
              setProblem('Percentages are 0.01–100; amounts look like 2500 or 2500.50.');
              return;
            }
            setProblem(null);
            onSet(
              'set_staff_limits',
              {
                p_staff_id: row.staff_id,
                p_max_discount_bp: bp,
                p_max_discount_paise: d,
                p_max_complimentary_paise: c,
                p_max_refund_paise: r,
              },
              `Limits saved for ${row.full_name}.`,
            );
          }}
        >
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            <Field label="Discount %" value={discountPct} onChange={setDiscountPct} placeholder="10" />
            <Field label="Discount cap ₹" value={discount} onChange={setDiscount} placeholder="500" />
            <Field label="On the house ₹" value={comp} onChange={setComp} placeholder="300" />
            <Field label="Refund ₹" value={refund} onChange={setRefund} placeholder="1000" />
          </div>
          <p className="text-xs text-ink-500">
            Leave a box empty to give no authority at all — that action will raise an approval
            every time instead.
          </p>
          {problem ? <p className="text-xs text-err">{problem}</p> : null}
          <button
            type="submit"
            disabled={busy}
            className="pressable rounded-md bg-[var(--action)] px-3 py-1.5 text-sm text-[var(--on-action)] disabled:opacity-40"
          >
            Save limits
          </button>
        </form>
      )}
    </Card>
  );
}

function Limit({ label, value, money }: { label: string; value: number | string | null; money?: boolean }) {
  return (
    <div>
      <dt className="text-xs text-ink-500">{label}</dt>
      <dd>
        {value === null ? (
          <span className="text-ink-400">Must ask</span>
        ) : money ? (
          <Money paise={Number(value)} />
        ) : (
          value
        )}
      </dd>
    </div>
  );
}

function Field({
  label,
  value,
  onChange,
  placeholder,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  placeholder: string;
}) {
  return (
    <label className="block">
      <span className="mb-1 block text-xs text-ink-500">{label}</span>
      <input
        value={value}
        onChange={(e) => onChange(e.target.value)}
        inputMode="decimal"
        placeholder={placeholder}
        className="w-full rounded-md border border-ink-300 px-2 py-1.5 text-sm"
      />
    </label>
  );
}

/**
 * The grid shows the resolved answer and marks which cells are a deliberate
 * departure from the role, because "can this person refund?" and "did someone
 * decide that specially?" are different questions and an auditor asks both.
 *
 * Sensitive permissions are flagged. `permissions.is_sensitive` exists in the
 * schema for exactly this: the ones that move money or erase evidence should
 * not be granted by a mis-tap.
 */
function PermissionGrid({
  row,
  catalogue,
  myPermissions,
  isOwner,
  busy,
  onSet,
}: {
  row: DirectoryRow;
  catalogue: PermissionRow[];
  myPermissions: string[];
  isOwner: boolean;
  busy: boolean;
  onSet: (fn: string, args: Record<string, unknown>, success: string) => void;
}) {
  const held = new Set(row.permissions);
  const categories = [...new Set(catalogue.map((p) => p.category))];

  if (row.role === 'owner') {
    return (
      <Card title="Permissions">
        <p className="text-sm text-ink-500">
          An owner holds every permission by role, so there is nothing to override.
        </p>
      </Card>
    );
  }

  return (
    <Card title="Permissions">
      <div className="space-y-3">
        {categories.map((category) => (
          <div key={category}>
            <p className="mb-1 text-xs font-medium uppercase tracking-wide text-ink-400">
              {category}
            </p>
            <ul className="grid gap-1 sm:grid-cols-2">
              {catalogue
                .filter((p) => p.category === category)
                .map((p) => {
                  const on = held.has(p.key as (typeof row.permissions)[number]);
                  const override = row.overrides[p.key];
                  // You cannot grant what you do not hold — the database
                  // refuses it, so the button does not offer it either.
                  const canGrant = isOwner || myPermissions.includes(p.key);
                  return (
                    <li key={p.key} className="flex items-center gap-2 text-sm">
                      <button
                        type="button"
                        disabled={busy || (!on && !canGrant)}
                        title={
                          !on && !canGrant
                            ? 'You cannot grant a permission you do not hold yourself'
                            : undefined
                        }
                        onClick={() =>
                          onSet(
                            'set_staff_permission',
                            {
                              p_staff_id: row.staff_id,
                              p_permission: p.key,
                              p_state: on ? 'revoke' : 'grant',
                            },
                            `${p.label} ${on ? 'revoked' : 'granted'}.`,
                          )
                        }
                        className={`h-5 w-5 shrink-0 rounded border text-xs disabled:opacity-30 ${
                          on ? 'border-ink-900 bg-ink-900 text-ink-50' : 'border-ink-300'
                        }`}
                        aria-label={`${on ? 'Revoke' : 'Grant'} ${p.label}`}
                      >
                        {on ? '✓' : ''}
                      </button>
                      <span className={`min-w-0 flex-1 truncate ${on ? '' : 'text-ink-400'}`}>
                        {p.label}
                        {p.is_sensitive ? <span className="ml-1 text-warn">•</span> : null}
                      </span>
                      {override !== undefined ? (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() =>
                            onSet(
                              'set_staff_permission',
                              { p_staff_id: row.staff_id, p_permission: p.key, p_state: 'default' },
                              `${p.label} back to the ${row.role} default.`,
                            )
                          }
                          className="shrink-0 text-xs text-ink-500 underline"
                        >
                          {override ? 'added' : 'removed'}
                        </button>
                      ) : null}
                    </li>
                  );
                })}
            </ul>
          </div>
        ))}
      </div>
      <p className="mt-3 text-xs text-ink-500">
        <span className="text-warn">•</span> moves money or erases evidence. Anything marked
        “added” or “removed” differs from the {row.role} default — tap it to put it back.
      </p>
    </Card>
  );
}
