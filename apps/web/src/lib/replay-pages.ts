/**
 * Replay in ascending ledger order. The checkpoint only advances after a
 * fetched row is dispatched, never because a newer broadcast happened to
 * arrive first. A failed page can safely be retried from the last checkpoint.
 */
export async function replayPages<T extends { id: number }>(
  cursor: { current: number },
  read: (after: number) => Promise<T[] | null>,
  dispatch: (row: T) => void,
  cancelled: () => boolean,
  pageSize = 500,
  maxPages = Infinity,
): Promise<'complete' | 'more' | 'interrupted'> {
  let pages = 0;
  while (!cancelled()) {
    const rows = await read(cursor.current);
    if (cancelled() || !rows) return 'interrupted';
    if (!rows.length) return 'complete';
    for (const row of rows) {
      if (cancelled()) return 'interrupted';
      if (row.id <= cursor.current) continue;
      dispatch(row);
      cursor.current = row.id;
    }
    if (rows.length < pageSize) return 'complete';
    pages += 1;
    if (pages >= maxPages) return 'more';
  }
  return 'interrupted';
}
