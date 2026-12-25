import { createVersionedCache } from './versioned-cache.ts';

type Context = { restaurant: { id: string }; menu_version: string };
type Snapshot<C, M> = C & { menu: M | null };

/** Always read QR/operational context live, cache only restaurant menu data.
 * A shared cold load must never share another table's context, even if
 * the QR or menu version changed between the two reads. */
export function createQrMenuReader<C extends Context, M extends object>() {
  const cachedMenu = createVersionedCache<M>();
  return async function read(
    code: string,
    fetchSnapshot: (code: string, includeMenu: boolean) => Promise<Snapshot<C, M> | null>,
  ): Promise<Snapshot<C, M> | null> {
    const context = await fetchSnapshot(code, false);
    if (!context) return null;

    try {
      const menu = await cachedMenu(context.restaurant.id, context.menu_version, async () => {
        const full = await fetchSnapshot(code, true);
        if (!full?.menu || full.restaurant.id !== context.restaurant.id ||
            full.menu_version !== context.menu_version) {
          throw new Error('QR or menu revision changed during load');
        }
        return full.menu;
      });
      return { ...context, menu };
    } catch {
      // Do not cache mismatched or failed results. Read one complete
      // consistent snapshot for THIS caller's own QR, including live context.
      return fetchSnapshot(code, true);
    }
  };
}
