'use client';

import { useCallback, useMemo, useState } from 'react';
import { createClient } from '@/lib/supabase/client';
import { Pill } from '@/components/ui';

export type RestaurantFeatureRow = {
  restaurant_id: string;
  restaurant_name: string;
  feature_key: string;
  feature_label: string;
  feature_category: string;
  plan_grants: boolean;
  plan_name: string | null;
  override_enabled: boolean | null;
  override_reason: string | null;
  override_expires_at: string | null;
  override_set_by: string | null;
  override_expired: boolean;
  effective: boolean;
  decided_by: 'override' | 'plan' | 'no_subscription';
};

/**
 * Per-restaurant feature overrides (requirement 60).
 *
 * This is the valve the plan editor deliberately refuses to be: one
 * restaurant gets something their plan leaves out, or loses something it
 * includes, without changing what anyone else was sold.
 *
 * `decided_by` comes from the view rather than being worked out here. The
 * resolution rule — core, then an unexpired override, then the plan — already
 * exists twice, in `app.restaurant_has_feature()` and in the view that the
 * test suite checks against it feature by feature. A third copy in TypeScript
 * would be the one that drifts, and it would drift silently, because a screen
 * showing the wrong answer looks like a bug in the feature rather than in the
 * screen.
 */
export function FeatureOverrides({
  restaurantId,
  restaurantName,
  planName,
}: {
  restaurantId: string;
  restaurantName: string;
  planName: string | null;
}) {
  const supabase = useMemo(() => createClient(), []);
  const [rows, setRows] = useState<RestaurantFeatureRow[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ tone: 'ok' | 'bad'; text: string } | null>(null);
  const [editing, setEditing] = useState<string | null>(null);

  const load = useCallback(async () => {
    const { data, error } = await supabase
      .from('v_restaurant_features')
      .select('*')
      .eq('restaurant_id', restaurantId)
      .order('sort_order');
    if (error) setNote({ tone: 'bad', text: error.message });
    setRows((data ?? []) as RestaurantFeatureRow[]);
  }, [supabase, restaurantId]);

  const call = useCallback(
    async (fn: string, args: Record<string, unknown>) => {
      setBusy(true);
      setNote(null);
      const { data, error } = await supabase.rpc(fn, args);
      if (error) {
        setNote({ tone: 'bad', text: error.message });
      } else {
        const result = data as { note?: string | null } | null;
        setNote({ tone: 'ok', text: result?.note ?? 'Saved.' });
        await load();
        setEditing(null);
      }
      setBusy(false);
    },
    [supabase, load],
  );

  if (rows === null) {
    return (
      <button
        type="button"
        onClick={() => void load()}
        className="rounded-md border border-neutral-300 px-3 py-1.5 text-sm"
      >
        Features for {restaurantName}
      </button>
    );
  }

  const overridden = rows.filter((r) => r.decided_by === 'override');
  const lapsed = rows.filter((r) => r.override_expired);

  return (
    <div className="space-y-2 rounded-md bg-neutral-50 p-3">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <p className="text-sm font-medium">
          What {restaurantName} gets
          {planName ? <span className="ml-1 text-neutral-500">· on {planName}</span> : null}
        </p>
        <p className="text-xs text-neutral-500">
          {overridden.length > 0 ? `${overridden.length} overridden` : 'all from the plan'}
          {lapsed.length > 0 ? ` · ${lapsed.length} lapsed` : ''}
        </p>
      </div>

      {note ? (
        <p
          className={`rounded px-2 py-1 text-xs ${
            note.tone === 'ok' ? 'bg-green-50 text-green-800' : 'bg-red-50 text-red-700'
          }`}
        >
          {note.text}
        </p>
      ) : null}

      <ul className="divide-y divide-neutral-200">
        {rows.map((row) => (
          <li key={row.feature_key} className="py-1.5">
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <span className={`min-w-0 flex-1 ${row.effective ? '' : 'text-neutral-400'}`}>
                {row.feature_label}
              </span>

              {row.decided_by === 'override' ? (
                <Pill tone={row.override_enabled ? 'success' : 'danger'}>
                  {row.override_enabled ? 'granted' : 'withheld'} by hand
                </Pill>
              ) : row.decided_by === 'no_subscription' ? (
                <Pill tone="warn">no live subscription</Pill>
              ) : (
                <Pill tone={row.plan_grants ? 'neutral' : 'neutral'}>
                  {row.plan_grants ? 'in their plan' : 'not in their plan'}
                </Pill>
              )}

              {row.override_expired ? <Pill tone="warn">override lapsed</Pill> : null}

              <button
                type="button"
                onClick={() => setEditing((v) => (v === row.feature_key ? null : row.feature_key))}
                className="text-xs text-neutral-500 underline"
              >
                {row.decided_by === 'override' ? 'change' : 'override'}
              </button>
            </div>

            {row.decided_by === 'override' && row.override_reason ? (
              <p className="mt-0.5 text-xs text-neutral-500">
                “{row.override_reason}”
                {row.override_set_by ? ` — ${row.override_set_by}` : ''}
                {row.override_expires_at
                  ? `, until ${new Date(row.override_expires_at).toLocaleDateString('en-IN')}`
                  : ', with no end date'}
              </p>
            ) : null}

            {editing === row.feature_key ? (
              <OverrideForm
                row={row}
                busy={busy}
                onSet={(args) => call('set_restaurant_feature', { p_restaurant_id: restaurantId, p_feature_key: row.feature_key, ...args })}
                onClear={() =>
                  call('clear_restaurant_feature', {
                    p_restaurant_id: restaurantId,
                    p_feature_key: row.feature_key,
                  })
                }
              />
            ) : null}
          </li>
        ))}
      </ul>
    </div>
  );
}

function OverrideForm({
  row,
  busy,
  onSet,
  onClear,
}: {
  row: RestaurantFeatureRow;
  busy: boolean;
  onSet: (args: Record<string, unknown>) => void;
  onClear: () => void;
}) {
  const [enabled, setEnabled] = useState(row.override_enabled ?? !row.plan_grants);
  const [reason, setReason] = useState(row.override_reason ?? '');
  const [until, setUntil] = useState(
    row.override_expires_at ? row.override_expires_at.slice(0, 10) : '',
  );
  const [problem, setProblem] = useState<string | null>(null);

  const redundant = enabled === row.plan_grants && row.decided_by !== 'no_subscription';

  return (
    <form
      className="mt-2 space-y-2 rounded-md border border-neutral-200 bg-white p-2"
      onSubmit={(e) => {
        e.preventDefault();
        if (!reason.trim()) {
          setProblem('Say why. In six months this is the only thing that explains it.');
          return;
        }
        setProblem(null);
        onSet({
          p_enabled: enabled,
          p_reason: reason.trim(),
          // A date means end of that day in the browser's zone, which is the
          // restaurant's: "until the 30th" should include the 30th.
          p_expires_at: until ? new Date(`${until}T23:59:59`).toISOString() : null,
        });
      }}
    >
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <button
          type="button"
          onClick={() => setEnabled(true)}
          className={`rounded-md px-2 py-1 text-xs ${
            enabled ? 'bg-neutral-900 text-white' : 'border border-neutral-300'
          }`}
        >
          Give it to them
        </button>
        <button
          type="button"
          onClick={() => setEnabled(false)}
          className={`rounded-md px-2 py-1 text-xs ${
            !enabled ? 'bg-neutral-900 text-white' : 'border border-neutral-300'
          }`}
        >
          Withhold it
        </button>
      </div>

      {redundant ? (
        <p className="text-xs text-neutral-500">
          Their plan already does this, so the override will change nothing today — it would only
          matter if their plan changed.
        </p>
      ) : null}

      <input
        value={reason}
        onChange={(e) => setReason(e.target.value)}
        placeholder="Why — e.g. trial while they decide on the upgrade"
        className="w-full rounded-md border border-neutral-300 px-2 py-1 text-sm"
      />

      <label className="block">
        <span className="mb-0.5 block text-xs text-neutral-500">
          Until (leave blank for no end date)
        </span>
        <input
          type="date"
          value={until}
          onChange={(e) => setUntil(e.target.value)}
          className="rounded-md border border-neutral-300 px-2 py-1 text-sm"
        />
        {!until ? (
          <span className="mt-0.5 block text-xs text-amber-700">
            An override nobody revisits is how a plan stops meaning anything. Give it an end date
            unless this is permanent.
          </span>
        ) : null}
      </label>

      {problem ? <p className="text-xs text-red-600">{problem}</p> : null}

      <div className="flex gap-2">
        <button
          type="submit"
          disabled={busy}
          className="rounded-md bg-neutral-900 px-3 py-1 text-xs text-white disabled:opacity-40"
        >
          Save override
        </button>
        {row.decided_by === 'override' || row.override_expired ? (
          <button
            type="button"
            disabled={busy}
            onClick={onClear}
            className="rounded-md border border-neutral-300 px-3 py-1 text-xs disabled:opacity-40"
          >
            Remove it, back to the plan
          </button>
        ) : null}
      </div>
    </form>
  );
}
