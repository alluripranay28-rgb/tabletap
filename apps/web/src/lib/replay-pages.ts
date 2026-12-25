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
): Promise<void> {
  while (!cancelled()) {
    const rows = await read(cursor.current);
    if (cancelled() || !rows || !rows.length) return;
    for (const row of rows) {
      if (cancelled()) return;
      if (row.id <= cursor.current) continue;
      dispatch(row);
      cursor.current = row.id;
    }
    if (rows.length < pageSize) return;
  }
}
