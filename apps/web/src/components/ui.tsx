import type { ReactNode } from 'react';
import { formatPaise } from '@tabletap/shared';

export function Money({ paise, className = '' }: { paise: number | null | undefined; className?: string }) {
  return <span className={`tabular ${className}`}>{formatPaise(paise ?? 0)}</span>;
}

/**
 * The reference calls this `.tag`, and it has no `.pill` at all — checked:
 * the string does not appear once in the file.
 *
 * Its tag is an outline, not a fill: `border:1px solid currentColor` over a
 * transparent background, so the word and its ring are one colour and the
 * card's own surface shows through. Ours were filled chips, which on a
 * dense screen read as five different backgrounds competing with the card.
 * The two filled kinds below are the reference's own exceptions —
 * `.tag.gold`, which is the merchandising badge, and `.tag.chef`.
 */
const TONES = {
  neutral: 'text-ink-600',
  info: 'text-sky-700',
  warn: 'text-warn',
  /* .tag.gold — bestseller, chef's pick. A merchandising badge in the
     restaurant's own badge colour, and one of the two the reference fills.
     Distinct from `warn`, which means something is wrong. */
  badge: 'bg-[var(--accent)] text-[var(--on-accent)] border-transparent',
  /* .tag.chef — the kitchen's own note, on the soft tint. */
  chef: 'bg-soft text-chef border-[var(--accent)]',
  danger: 'text-err',
  success: 'text-ok',
} as const;

export function Pill({
  children,
  tone = 'neutral',
}: {
  children: ReactNode;
  tone?: keyof typeof TONES;
}) {
  return (
    <span className={`inline-block rounded-full border border-current px-2 py-px text-[13px] font-bold ${TONES[tone]}`}>
      {children}
    </span>
  );
}

/** Maps an order item status to the tone a dashboard should show it in. */
export function StatusPill({ status }: { status: string }) {
  const tone =
    status === 'ready' ? 'success'
    : status === 'preparing' ? 'info'
    : status === 'served' ? 'neutral'
    : status === 'cancelled' ? 'danger'
    : 'warn';
  return <Pill tone={tone}>{status.replace('_', ' ')}</Pill>;
}

export function Card({
  title,
  action,
  children,
  className = '',
}: {
  title?: ReactNode;
  action?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    // .card: a 16px corner and 14px of padding. Ours was 12 and 16 — a
    // tighter corner and a looser inside, on every card of every staff
    // screen at once. The heading is the reference's own h2 at 18/700,
    // which ours had at 14/600: a card title that read as a label.
    <section className={`staff-card min-w-0 rounded-2xl border border-ink-200 surface shadow-sm ${className}`}>
      {(title || action) && (
        <header className="staff-card-header flex items-center justify-between gap-3 border-b border-ink-100 px-[14px] py-2.5">
          <h2 className="text-[18px] font-bold text-ink-800">{title}</h2>
          {action}
        </header>
      )}
      <div className="staff-card-body min-w-0 p-[14px]">{children}</div>
    </section>
  );
}

export function Stat({ label, value, hint }: { label: string; value: ReactNode; hint?: string }) {
  return (
    // .stat is a .card, so the same 16/14. Its value is 800 at 22px with
    // tabular figures — ours was 600 at 24, heavier-looking but lighter,
    // and the figures shifted as they changed. The label is 13px plain:
    // the uppercase and letter-spacing were ours, not the reference's.
    <div className="staff-stat min-w-0 rounded-2xl border border-ink-200 surface p-[14px] shadow-sm">
      <div className="text-[13px] font-medium text-ink-500">{label}</div>
      <div className="mt-1 text-[22px] font-extrabold tabular text-ink-900">{value}</div>
      {hint && <div className="mt-0.5 text-xs text-ink-500">{hint}</div>}
    </div>
  );
}

export function EmptyState({ title, body }: { title: string; body?: string }) {
  return (
    <div className="rounded-xl border border-dashed border-ink-300 px-6 py-10 text-center">
      <p className="text-sm font-medium text-ink-700">{title}</p>
      {body && <p className="mt-1 text-sm text-ink-500">{body}</p>}
    </div>
  );
}

/**
 * Shown when a screen exists as a shell but its behaviour is not built yet.
 * Naming the RPC and the module keeps the scaffold honest about what is and
 * is not wired up.
 */
export function NotBuiltYet({
  what,
  modules,
  calls,
}: {
  what: string;
  modules: string;
  calls?: string[];
}) {
  return (
    <div className="rounded-xl border border-dashed border-ink-300 bg-ink-50 p-6">
      <p className="text-sm font-medium text-ink-700">{what}</p>
      <p className="mt-1 text-sm text-ink-500">Requirements {modules}.</p>
      {calls?.length ? (
        <p className="mt-3 text-xs text-ink-500">
          Server side is ready; this screen will call{' '}
          {calls.map((c, i) => (
            <span key={c}>
              {i > 0 && ', '}
              <code className="rounded surface px-1 py-0.5 font-mono text-ink-700 ring-1 ring-ink-200">{c}</code>
            </span>
          ))}
          .
        </p>
      ) : null}
    </div>
  );
}
