/**
 * Read the ordered ledger in bounded pages; only successfully handled
 * ledger rows advance the recovery cursor (live broadcasts do not).
 */
export async function replayPages<T extends { id: number }>(opts: {
  cursor: () => number;
  advance: (id: number) => void;
  cancelled: () => boolean;
  read: (after: number, limit: number) => Promise<T[]>;
  dispatch: (row: T) => void;
}) {
  const limit = 500;
  while (!opts.cancelled()) {
    const rows = await opts.read(opts.cursor(), limit);
    if (opts.cancelled()) return;
    for (const row of rows) {
      if (opts.cancelled()) return;
      if (row.id <= opts.cursor()) continue;
      opts.dispatch(row);
      opts.advance(row.id);
    }
    if (rows.length < limit) return;
  }
}
