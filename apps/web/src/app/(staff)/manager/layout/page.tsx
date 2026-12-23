import { redirect } from 'next/navigation';
import Link from 'next/link';
import { createClient } from '@/lib/supabase/server';
import { can, getStaffIdentity } from '@/lib/auth';
import { LayoutEditor, type LayoutTable } from '../layout-editor';

export const dynamic = 'force-dynamic';

/**
 * The floor plan editor (module 16).
 *
 * An owner has no branch of their own — branch_id is null by design and
 * means "all of them" — but a floor plan is one specific room. So the branch
 * comes from the staff member when they have one, and otherwise from the
 * only branch there is; a restaurant with several and an owner editing them
 * picks from the floor board first.
 */
export default async function FloorLayoutPage({
  searchParams,
}: {
  searchParams: Promise<{ branch?: string }>;
}) {
  const identity = await getStaffIdentity();
  if (!identity) redirect('/login');
  if (!can(identity, 'table.manage')) redirect('/');

  const supabase = await createClient();
  const { data: branches } = await supabase.from('branches').select('id, name').order('name');
  const all = branches ?? [];
  const asked = (await searchParams).branch;
  const branchId = asked ?? identity.branchId ?? (all.length === 1 ? all[0]!.id : null);

  if (!branchId) {
    return (
      <main className="space-y-4">
        <h1 className="text-xl font-semibold text-ink-900">Floor plan</h1>
        <p className="text-sm text-ink-600">Which branch are you laying out?</p>
        <ul className="space-y-2">
          {all.map((b) => (
            <li key={b.id}>
              <Link href={`/manager/layout?branch=${b.id}`} className="underline">{b.name}</Link>
            </li>
          ))}
        </ul>
      </main>
    );
  }

  const { data: tables } = await supabase
    .from('restaurant_tables')
    .select('id, label, zone, seats, state, pos_x, pos_y, shape')
    .eq('branch_id', branchId)
    .eq('is_active', true)
    .order('sort_order');

  return (
    <main className="space-y-4">
      <div className="flex items-center justify-between">
        <h1 className="text-xl font-semibold text-ink-900">Floor plan</h1>
        <Link href="/manager" className="text-sm underline">Back to the floor</Link>
      </div>
      <LayoutEditor
        tables={(tables ?? []) as LayoutTable[]}
        branchId={branchId}
        branchName={all.find((b) => b.id === branchId)?.name ?? 'this branch'}
      />
    </main>
  );
}
