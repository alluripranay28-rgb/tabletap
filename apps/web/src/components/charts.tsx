import { formatPaise } from '@tabletap/shared';

/**
 * The reference's two charts, which this app had neither of.
 *
 * No charting library. Both are a handful of divs the reference sizes by
 * percentage, and a library would bring a bundle, a theme of its own to
 * fight ours, and a canvas a screen reader cannot read — to draw eight
 * rectangles. The figures are in the markup either way, so a reader that
 * ignores the bars still gets the numbers.
 */

/** .hb — a sorted list of labelled bars. The reference's default is top 8. */
export function HBars({
  rows,
  format = (v) => formatPaise(v),
  limit = 8,
  empty = 'Nothing here yet.',
}: {
  rows: Array<[string, number]>;
  format?: (value: number) => string;
  limit?: number;
  empty?: string;
}) {
  const top = [...rows].sort((a, b) => b[1] - a[1]).slice(0, limit);
  // Max of 1, not of nothing: an all-zero day would divide by zero and a
  // single row would otherwise always draw full width.
  const max = Math.max(1, ...top.map(([, v]) => v));

  if (top.length === 0) return <p className="text-sm text-ink-500">{empty}</p>;

  return (
    <div>
      {top.map(([label, value]) => (
        <div
          key={label}
          className="staff-chart-row my-[5px] grid grid-cols-[130px_1fr_auto] items-center gap-2 text-xs"
        >
          <span className="truncate text-ink-700">{label}</span>
          <span className="min-w-0">
            <i
              className="block h-2 rounded-[4px] transition-[width] duration-[600ms] ease-linear"
              style={{ width: `${(value / max) * 100}%`, background: 'var(--action)' }}
            />
          </span>
          <span className="tabular text-ink-900">{format(value)}</span>
        </div>
      ))}
    </div>
  );
}

/** .bar + .lbl — one column per day, 130px tall, with the peak written out. */
export function Cols({
  rows,
  format = (v) => formatPaise(v),
}: {
  rows: Array<[string, number]>;
  format?: (value: number) => string;
}) {
  const max = Math.max(1, ...rows.map(([, v]) => v));

  return (
    <div>
      <div className="flex h-[130px] items-end gap-[3px]">
        {rows.map(([label, value]) => (
          <div
            key={label}
            title={`${label}: ${format(value)}`}
            className="min-w-0 flex-1 rounded-t-[3px] transition-[height] duration-[600ms] ease-linear"
            style={{ height: `${(value / max) * 100}%`, background: 'var(--action)' }}
          />
        ))}
      </div>
      <div className="flex gap-[3px] text-[10px] text-ink-500">
        {rows.map(([label]) => (
          <span key={label} className="min-w-0 flex-1 overflow-hidden text-center">
            {label}
          </span>
        ))}
      </div>
      <p className="mt-1 text-sm text-ink-500">Peak {format(max)}</p>
    </div>
  );
}
