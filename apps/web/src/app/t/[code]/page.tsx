import { notFound } from 'next/navigation';
import { createServiceClient } from '@/lib/supabase/service';
import { createQrMenuReader } from '@/lib/qr-menu-reader';
import type { ComponentProps } from 'react';
import { isOpenNow } from '@tabletap/shared';
import { GuestApp } from './guest-app';

export const dynamic = 'force-dynamic';

/**
 * The guest's whole world: /t/<public_code>.
 *
 * This is what the printed QR encodes, and the code never changes — menu
 * edits, price changes and rebranding all resolve through table_qr_codes at
 * scan time, so a sticker printed today still works years from now
 * (module 3).
 *
 * The menu and branding are fetched here, on the server, so the guest sees
 * the restaurant immediately rather than a spinner. That read uses the
 * service role because no principal exists yet — the guest has not been
 * issued a session token at this point — so it is scoped explicitly to the
 * restaurant the scanned code belongs to, and reads nothing else. Opening the
 * session and everything that follows runs under the guest's own scoped JWT.
 */
type RequestTypeRow = {
  id: string;
  key: string;
  label: string;
  label_translations: Record<string, string>;
  icon: string | null;
  branch_id: string | null;
  sort_order: number;
};

/**
 * A restaurant may define "Drinking water" once for the whole business and
 * again for one branch that words it differently. The branch's row is the
 * more specific answer, so it wins; order is otherwise preserved.
 */
function dedupeByKey(rows: RequestTypeRow[]): RequestTypeRow[] {
  const byKey = new Map<string, RequestTypeRow>();
  for (const row of rows) {
    const held = byKey.get(row.key);
    if (!held || (held.branch_id === null && row.branch_id !== null)) byKey.set(row.key, row);
  }
  return [...byKey.values()].sort((a, b) => a.sort_order - b.sort_order);
}

// Infer the exact existing guest component contract without changing JSX.
type GuestProps = ComponentProps<typeof GuestApp>;
type QrContext = Pick<GuestProps, 'restaurant' | 'branch' | 'table'> & {
  requestTypes: RequestTypeRow[];
  menu_version: string;
};
type Menu = Pick<GuestProps, 'categories' | 'items'>;
const readQrMenu = createQrMenuReader<QrContext, Menu>();

export default async function TablePage({ params }: { params: Promise<{ code: string }> }) {
  const { code } = await params;
  const service = createServiceClient();
  const snapshot = await readQrMenu(code, async (publicCode, includeMenu) => {
    const { data, error } = await service.rpc('qr_menu_snapshot', {
      p_public_code: publicCode, p_include_menu: includeMenu,
    });
    // A transient failure is not an inactive QR, nor an empty menu to cache.
    if (error) throw new Error('QR menu read failed');
    return data as (QrContext & { menu: Menu | null }) | null;
  });
  if (!snapshot) notFound();
  if (!snapshot.menu) throw new Error('QR menu missing');
  const { restaurant, branch, table, requestTypes, menu: { categories, items } } = snapshot;

  return (
    <GuestApp
      publicCode={code}
      restaurant={restaurant}
      branch={branch}
      table={table}
      categories={categories}
      items={items}
      requestTypes={dedupeByKey(requestTypes)}
      /* Worked out here, where reading a clock during render is what a
         server component is for. The client re-checks it on a timer: a
         table that sat down at ten to closing should stop being able to
         order at closing, not at their next reload.

         Only when hours have actually been set. isOpenNow answers false
         for a branch with no rows, and a restaurant that has not filled
         in its hours yet means "we did not say", not "we are shut" —
         defaulting to shut would silently close every new restaurant on
         the platform the day it onboards. */
      closedAtLoad={
        branch.operating_hours?.length
          ? !isOpenNow(branch.operating_hours, branch.timezone)
          : false
      }
    />
  );
}
