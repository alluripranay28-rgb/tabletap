'use client';

import { useCallback, useState, useTransition } from 'react';
import { createClient } from '@/lib/supabase/client';
import { RpcError, setDutyStatus } from '@/lib/rpc';

type Candidate = { id: string; full_name: string };

/**
 * Requirement 11's On Duty / Off Duty switch, and the handover it forces.
 *
 * Going off duty while still holding tables or open requests is refused by
 * the database with hint 'handover_required'. That refusal is the feature,
 * not an error: a waiter walking out with six live tables is exactly what
 * requirement 11 is trying to prevent. So the refusal opens a chooser rather
 * than printing a message, and the successor list is read with the same
 * conditions set_duty_status enforces — a waiter, in this branch, on duty,
 * and not the person leaving. A name the function would reject is never
 * offered in the first place.
 *
 * The branch filter has to be applied here rather than left to RLS:
 * `staff_colleague_select` scopes colleagues to the restaurant, not the
 * branch, so a two-branch restaurant would otherwise offer a waiter working
 * somewhere else entirely.
 */
export function DutyToggle({
  initialOnDuty,
  staffId,
  branchId,
}: {
  initialOnDuty: boolean;
  staffId: string;
  branchId: string | null;
}) {
  const [onDuty, setOnDuty] = useState(initialOnDuty);
  const [handoverPrompt, setHandoverPrompt] = useState<string | null>(null);
  const [candidates, setCandidates] = useState<Candidate[] | null>(null);
  const [chosen, setChosen] = useState<string>('');
  const [note, setNote] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  const loadCandidates = useCallback(async () => {
    const supabase = createClient();
    let query = supabase
      .from('staff')
      .select('id, full_name')
      .eq('role', 'waiter')
      .eq('is_active', true)
      .eq('is_on_duty', true)
      .neq('id', staffId);
    // `is not distinct from` in the function: a branchless waiter hands over
    // to another branchless waiter, which is `is null`, not `eq null`.
    query = branchId === null ? query.is('branch_id', null) : query.eq('branch_id', branchId);
    const { data } = await query.order('full_name');
    setCandidates((data ?? []) as Candidate[]);
  }, [staffId, branchId]);

  function toggle(handoverTo?: string, handoverNote?: string) {
    setError(null);
    startTransition(async () => {
      try {
        const result = await setDutyStatus(createClient(), !onDuty, handoverTo, handoverNote);
        setOnDuty(result.is_on_duty);
        setHandoverPrompt(null);
        setCandidates(null);
        setChosen('');
        setNote('');
      } catch (err) {
        if (err instanceof RpcError && err.hint === 'handover_required') {
          setHandoverPrompt(err.message);
          await loadCandidates();
        } else if (err instanceof RpcError && err.hint === 'handover_target_unavailable') {
          // They went off duty between the list being drawn and the tap.
          setError(err.message);
          await loadCandidates();
        } else {
          setError(err instanceof Error ? err.message : 'Could not change duty status');
        }
      }
    });
  }

  return (
    <div className="flex flex-col items-end gap-1">
      <button
        type="button"
        disabled={pending}
        onClick={() => toggle()}
        className={`no-select inline-flex items-center gap-2 rounded-full px-3 py-1.5 text-sm font-medium transition
          ${onDuty
            ? 'bg-emerald-600 text-white hover:bg-emerald-700'
            : 'bg-ink-200 text-ink-700 hover:bg-ink-300'}
          disabled:opacity-60`}
      >
        <span className={`size-2 rounded-full ${onDuty ? 'surface' : 'bg-ink-500'}`} aria-hidden />
        {onDuty ? 'On duty' : 'Off duty'}
      </button>

      {error && <p className="max-w-xs text-right text-xs text-rose-700">{error}</p>}

      {handoverPrompt && (
        <div className="fixed inset-0 z-40 flex items-center justify-center p-4" role="dialog" aria-modal="true">
          <button
            type="button"
            aria-label="Stay on duty"
            onClick={() => {
              setHandoverPrompt(null);
              setCandidates(null);
            }}
            className="absolute inset-0 bg-ink-900/50"
          />
          <div className="relative w-full max-w-sm rounded-2xl surface p-5 text-left shadow-xl">
            <h2 className="text-base font-semibold text-ink-900">Hand your tables over</h2>
            <p className="mt-1 text-sm text-ink-600">{handoverPrompt}</p>

            {candidates === null ? (
              <p className="mt-4 text-sm text-ink-500">Finding waiters on duty…</p>
            ) : candidates.length === 0 ? (
              <p className="mt-4 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900 ring-1 ring-amber-200">
                No other waiter is on duty in this branch. Ask someone to clock in, or ask a manager to reassign your
                tables, before you go off duty.
              </p>
            ) : (
              <>
                <label htmlFor="handover-to" className="mt-4 block text-xs font-medium text-ink-700">
                  Hand over to
                </label>
                <select
                  id="handover-to"
                  value={chosen}
                  onChange={(e) => setChosen(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-ink-300 surface px-3 py-2 text-sm outline-none focus:border-ink-500"
                >
                  <option value="">Choose a waiter…</option>
                  {candidates.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.full_name}
                    </option>
                  ))}
                </select>

                <label htmlFor="handover-note" className="mt-3 block text-xs font-medium text-ink-700">
                  Anything they should know? (optional)
                </label>
                <input
                  id="handover-note"
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                  placeholder="Table 4 is waiting on dessert"
                  className="mt-1 w-full rounded-lg border border-ink-300 px-3 py-2 text-sm outline-none focus:border-ink-500"
                />

                <button
                  type="button"
                  disabled={pending || !chosen}
                  onClick={() => toggle(chosen, note.trim() || undefined)}
                  className="mt-4 w-full rounded-lg bg-[var(--action)] px-4 py-2.5 text-sm font-semibold text-[var(--on-action)] disabled:opacity-50"
                >
                  {pending ? 'Handing over…' : 'Hand over and go off duty'}
                </button>
              </>
            )}

            <button
              type="button"
              onClick={() => {
                setHandoverPrompt(null);
                setCandidates(null);
              }}
              className="mt-2 w-full rounded-lg px-4 py-2 text-sm font-medium text-ink-600"
            >
              Stay on duty
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
