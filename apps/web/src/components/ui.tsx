import type { ReactNode } from 'react';
import { formatPaise } from '@tabletap/shared';

export function Money({ paise, className = '' }: { paise: number | null | undefined; className?: string }) {
  return <span className={`tabular ${className}`}>{formatPaise(paise ?? 0)}</span>;
}

const TONES = {
  neutral: 'bg-ink-100 text-ink-700 ring-ink-200',
  info: 'bg-sky-50 text-sky-800 ring-sky-200',
  warn: 'bg-amber-50 text-amber-900 ring-amber-200',
  /* Bestseller, chef's pick — a merchandising badge, in the restaurant's
     own badge colour. Distinct from `warn`, which means something is wrong
     and is read that way on the staff screens. */
  badge: 'bg-[var(--accent)] text-[var(--on-accent)] ring-transparent',
  danger: 'bg-rose-50 text-rose-800 ring-rose-200',
  success: 'bg-emerald-50 text-emerald-800 ring-emerald-200',
} as const;

export function Pill({
  children,
  tone = 'neutral',
}: {
  children: ReactNode;
  tone?: keyof typeof TONES;
}) {
  return (
    <span className={`inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium ring-1 ring-inset ${TONES[tone]}`}>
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
    <section className={`rounded-xl border border-ink-200 surface shadow-sm ${className}`}>
      {(title || action) && (
        <header className="flex items-center justify-between gap-3 border-b border-ink-100 px-4 py-3">
          <h2 className="text-sm font-semibold text-ink-800">{title}</h2>
          {action}
        </header>
      )}
      <div className="p-4">{children}</div>
    </section>
  );
}

export function Stat({ label, value, hint }: { label: string; value: ReactNode; hint?: string }) {
  return (
    <div className="rounded-xl border border-ink-200 surface px-4 py-3 shadow-sm">
      <div className="text-xs font-medium uppercase tracking-wide text-ink-500">{label}</div>
      <div className="mt-1 text-2xl font-semibold text-ink-900">{value}</div>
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
