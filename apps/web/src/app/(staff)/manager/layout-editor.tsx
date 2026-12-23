'use client';

import { useCallback, useMemo, useRef, useState } from 'react';
import { createClient } from '@/lib/supabase/client';
import { Card, Pill } from '@/components/ui';

export type LayoutTable = {
  id: string; label: string; zone: string | null; seats: number;
  state: string; pos_x: number | null; pos_y: number | null; shape: string;
};

const SHAPES = ['square', 'round', 'rect', 'booth', 'bar'] as const;
type Shape = (typeof SHAPES)[number];

/**
 * The coordinate space, matching 0073: 0..1000 on both axes, and not pixels.
 *
 * The canvas is square and both axes use the same scale, so what a manager
 * draws keeps its proportions on a phone, a tablet and the monitor in the
 * office. A canvas that stretched to its container would make two tables a
 * metre apart look a metre apart in one direction and three in the other.
 */
const SPACE = 1000;
const SNAP = 10;

const STATE_TONE: Record<string, string> = {
  available: 'bg-emerald-100 border-emerald-400',
  occupied: 'bg-sky-100 border-sky-400',
  reserved: 'bg-amber-100 border-amber-400',
  billing_pending: 'bg-violet-100 border-violet-400',
  cleaning_required: 'bg-rose-100 border-rose-400',
  unavailable: 'bg-ink-100 border-ink-300',
};

/** Where a table sits when nobody has placed it yet.
 *
 *  Everything at (0,0) would be a single pile in the corner, and a manager
 *  opening this for the first time would have to drag fifteen tables out of
 *  it before they could start. A grid in placement order is something to
 *  rearrange rather than something to untangle. */
function autoGrid(tables: LayoutTable[]): Map<string, { x: number; y: number }> {
  const cols = Math.ceil(Math.sqrt(tables.length)) || 1;
  const step = SPACE / (cols + 1);
  const out = new Map<string, { x: number; y: number }>();
  tables.forEach((t, n) => {
    out.set(t.id, {
      x: Math.round(step * ((n % cols) + 1)),
      y: Math.round(step * (Math.floor(n / cols) + 1)),
    });
  });
  return out;
}

/**
 * The drag-and-drop floor plan (module 16).
 *
 * It is a page of its own rather than a mode on the floor board, because on
 * the floor board a tap on a table opens what a manager needs mid-service —
 * transfer, merge, assign a waiter. Making that same tap sometimes mean
 * "pick up and move" would put a mis-drag between a busy manager and a bill.
 *
 * Nothing here is live. The board shows what is happening now and refetches
 * constantly; this is the room's shape, which changes when the furniture
 * does. Positions are edited locally and written in one call, so a save is
 * all-or-nothing and a half-moved floor cannot exist.
 */
export function LayoutEditor({
  tables: initial, branchId, branchName,
}: {
  tables: LayoutTable[];
  branchId: string;
  branchName: string;
}) {
  const [supabase] = useState(createClient);
  const canvas = useRef<HTMLDivElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [snap, setSnap] = useState(true);

  const placed = useMemo(() => initial.filter((t) => t.pos_x !== null && t.pos_y !== null), [initial]);
  const unplaced = useMemo(() => initial.filter((t) => t.pos_x === null || t.pos_y === null), [initial]);

  const [pos, setPos] = useState<Record<string, { x: number; y: number }>>(() => {
    const fallback = autoGrid(unplaced);
    return Object.fromEntries(initial.map((t) => [t.id,
      t.pos_x !== null && t.pos_y !== null
        ? { x: Number(t.pos_x), y: Number(t.pos_y) }
        : fallback.get(t.id) ?? { x: SPACE / 2, y: SPACE / 2 },
    ]));
  });
  const [shapes, setShapes] = useState<Record<string, string>>(
    () => Object.fromEntries(initial.map((t) => [t.id, t.shape])),
  );
  const [dirty, setDirty] = useState(unplaced.length > 0);

  const move = useCallback((id: string, x: number, y: number) => {
    const clamp = (v: number) => Math.max(0, Math.min(SPACE, v));
    const round = (v: number) => (snap ? Math.round(v / SNAP) * SNAP : Math.round(v));
    setPos((p) => ({ ...p, [id]: { x: round(clamp(x)), y: round(clamp(y)) } }));
    setDirty(true);
  }, [snap]);

  /** Pointer events rather than mouse events, so the same code works for a
   *  manager on a tablet — which is what is actually on the pass. */
  const onPointerDown = useCallback((e: React.PointerEvent, id: string) => {
    const box = canvas.current?.getBoundingClientRect();
    if (!box) return;
    setSelected(id);
    const el = e.currentTarget as HTMLElement;
    el.setPointerCapture(e.pointerId);

    const toSpace = (clientX: number, clientY: number) => ({
      x: ((clientX - box.left) / box.width) * SPACE,
      y: ((clientY - box.top) / box.height) * SPACE,
    });
    const start = toSpace(e.clientX, e.clientY);
    const origin = pos[id] ?? { x: start.x, y: start.y };
    // The grab offset, so a table does not jump its own centre to the cursor
    // the moment it is picked up.
    const dx = origin.x - start.x;
    const dy = origin.y - start.y;

    const onMove = (ev: PointerEvent) => {
      const p = toSpace(ev.clientX, ev.clientY);
      move(id, p.x + dx, p.y + dy);
    };
    const onUp = () => {
      el.releasePointerCapture(e.pointerId);
      el.removeEventListener('pointermove', onMove);
      el.removeEventListener('pointerup', onUp);
    };
    el.addEventListener('pointermove', onMove);
    el.addEventListener('pointerup', onUp);
  }, [pos, move]);

  /** Arrow keys move the selected table. Drag alone would mean a manager who
   *  cannot use a pointer cannot lay out their own floor. */
  const onKeyDown = useCallback((e: React.KeyboardEvent, id: string) => {
    const step = e.shiftKey ? 1 : SNAP;
    const d: Record<string, [number, number]> = {
      ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step],
    };
    const delta = d[e.key];
    if (!delta) return;
    e.preventDefault();
    const cur = pos[id] ?? { x: 0, y: 0 };
    move(id, cur.x + delta[0], cur.y + delta[1]);
  }, [pos, move]);

  const save = useCallback(async () => {
    setBusy(true); setError(null); setNote(null);
    const payload = initial.map((t) => ({
      id: t.id,
      x: pos[t.id]?.x ?? 0,
      y: pos[t.id]?.y ?? 0,
      shape: shapes[t.id] ?? t.shape,
    }));
    const { data, error: e } = await supabase.rpc('save_floor_layout', {
      p_branch_id: branchId, p_tables: payload,
    });
    if (e) setError(e.message);
    else {
      setNote(`${(data as { saved: number }).saved} tables placed. The floor board now draws this plan.`);
      setDirty(false);
    }
    setBusy(false);
  }, [supabase, branchId, initial, pos, shapes]);

  const clear = useCallback(async () => {
    setBusy(true); setError(null); setNote(null);
    const { error: e } = await supabase.rpc('clear_floor_layout', { p_branch_id: branchId });
    if (e) setError(e.message);
    else {
      setPos(Object.fromEntries([...autoGrid(initial)]));
      setDirty(true);
      setNote('The plan is cleared. The floor board is back to its grid until you save a new one.');
    }
    setBusy(false);
  }, [supabase, branchId, initial]);

  const current = initial.find((t) => t.id === selected) ?? null;

  return (
    <Card title={`Floor plan — ${branchName}`}>
      <p className="mb-3 text-sm text-ink-600">
        Drag each table to where it stands in the room. Select one and use the
        arrow keys for small adjustments. Until you save a plan, the floor
        board shows a grid.
      </p>

      <div className="mb-3 flex flex-wrap items-center gap-2 text-sm">
        <button
          type="button"
          disabled={busy || !dirty}
          className="rounded-lg bg-ink-900 px-3 py-1.5 text-white disabled:opacity-50"
          onClick={save}
        >
          {dirty ? 'Save plan' : 'Saved'}
        </button>
        <button
          type="button"
          disabled={busy}
          className="rounded-lg border border-ink-300 px-3 py-1.5"
          onClick={() => { setPos(Object.fromEntries([...autoGrid(initial)])); setDirty(true); }}
        >
          Arrange in a grid
        </button>
        <button
          type="button"
          disabled={busy}
          className="rounded-lg border border-ink-300 px-3 py-1.5"
          onClick={clear}
        >
          Clear plan
        </button>
        <label className="flex items-center gap-1.5 text-ink-600">
          <input type="checkbox" checked={snap} onChange={(e) => setSnap(e.target.checked)} />
          snap to grid
        </label>
        {unplaced.length > 0 && (
          <Pill tone="warn">
            {unplaced.length} table{unplaced.length === 1 ? '' : 's'} not placed yet
          </Pill>
        )}
      </div>

      {error && <p className="mb-3 rounded-lg bg-rose-50 px-3 py-2 text-sm text-rose-700">{error}</p>}
      {note && <p className="mb-3 rounded-lg bg-emerald-50 px-3 py-2 text-sm text-emerald-700">{note}</p>}

      <div className="grid gap-4 lg:grid-cols-[1fr_240px]">
        <div
          ref={canvas}
          className="relative aspect-square w-full touch-none overflow-hidden rounded-xl border border-ink-200 bg-ink-50"
          style={{
            backgroundImage:
              'linear-gradient(to right, rgba(0,0,0,.05) 1px, transparent 1px),' +
              'linear-gradient(to bottom, rgba(0,0,0,.05) 1px, transparent 1px)',
            backgroundSize: '10% 10%',
          }}
          onPointerDown={(e) => { if (e.target === e.currentTarget) setSelected(null); }}
        >
          {initial.map((t) => {
            const p = pos[t.id] ?? { x: 0, y: 0 };
            const shape = shapes[t.id] ?? t.shape;
            const isUnplaced = t.pos_x === null || t.pos_y === null;
            const w = shape === 'rect' || shape === 'bar' ? 13 : 9;
            return (
              <button
                key={t.id}
                type="button"
                tabIndex={0}
                aria-label={`Table ${t.label}${t.zone ? `, ${t.zone}` : ''}, ${t.seats} seats`}
                onPointerDown={(e) => onPointerDown(e, t.id)}
                onKeyDown={(e) => onKeyDown(e, t.id)}
                className={`absolute flex cursor-grab touch-none select-none flex-col items-center
                  justify-center border-2 text-[10px] font-semibold leading-tight shadow-sm
                  ${STATE_TONE[t.state] ?? STATE_TONE.unavailable}
                  ${shape === 'round' ? 'rounded-full' : shape === 'booth' ? 'rounded-t-2xl' : 'rounded-md'}
                  ${selected === t.id ? 'ring-2 ring-ink-900 ring-offset-1' : ''}
                  ${isUnplaced ? 'border-dashed' : ''}`}
                style={{
                  left: `${(p.x / SPACE) * 100}%`,
                  top: `${(p.y / SPACE) * 100}%`,
                  width: `${w}%`,
                  height: '9%',
                  transform: 'translate(-50%, -50%)',
                }}
              >
                <span className="text-ink-900">{t.label}</span>
                <span className="font-normal text-ink-600">{t.seats}p</span>
              </button>
            );
          })}
        </div>

        <div className="flex flex-col gap-3 text-sm">
          {current ? (
            <>
              <div>
                <p className="font-medium text-ink-900">Table {current.label}</p>
                <p className="text-xs text-ink-500">
                  {current.zone ?? 'No zone'} · {current.seats} seats · {current.state.replace('_', ' ')}
                </p>
              </div>
              <label className="flex flex-col gap-1">
                <span className="text-ink-600">Shape</span>
                <select
                  className="rounded-lg border border-ink-300 surface px-3 py-2 text-sm"
                  value={shapes[current.id] ?? current.shape}
                  onChange={(e) => {
                    setShapes((s) => ({ ...s, [current.id]: e.target.value as Shape }));
                    setDirty(true);
                  }}
                >
                  {SHAPES.map((s) => <option key={s} value={s}>{s}</option>)}
                </select>
              </label>
              <p className="text-xs text-ink-500">
                At {Math.round(pos[current.id]?.x ?? 0)}, {Math.round(pos[current.id]?.y ?? 0)}.
                Arrow keys move it; hold shift for fine steps.
              </p>
            </>
          ) : (
            <p className="text-ink-500">
              Select a table to change its shape, or drag one to move it.
            </p>
          )}

          <div className="mt-2 border-t border-ink-200 pt-3">
            <p className="mb-2 text-xs uppercase tracking-wide text-ink-500">Colours</p>
            <ul className="space-y-1 text-xs text-ink-600">
              {Object.entries({
                available: 'Free', occupied: 'Seated', reserved: 'Held',
                billing_pending: 'Billing', cleaning_required: 'Needs cleaning',
                unavailable: 'Closed',
              }).map(([k, label]) => (
                <li key={k} className="flex items-center gap-2">
                  <span className={`inline-block h-3 w-3 rounded border ${STATE_TONE[k]}`} />
                  {label}
                </li>
              ))}
            </ul>
            <p className="mt-2 text-xs text-ink-500">
              The colours are live states, shown so the plan reads like the
              board. They are not part of what you save.
            </p>
          </div>
        </div>
      </div>

      <p className="mt-3 text-xs text-ink-500">
        {placed.length} of {initial.length} tables have a saved position.
      </p>
    </Card>
  );
}
