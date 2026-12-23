import { NextResponse } from 'next/server';
import { getStaffIdentity } from '@/lib/auth';
import { createServiceClient } from '@/lib/supabase/service';

/**
 * An owner or manager setting a new password for someone on their team.
 *
 * WHY THIS EXISTS AT ALL
 *
 * The emailed reset link at /reset is the normal path and should stay the
 * normal path. It does not cover the case this product actually runs into:
 * a waiter at the start of a shift whose registered address is the owner's,
 * or a mailbox nobody has opened since they were hired. Telling that person
 * to check their email means they cannot take tables, and the shift does
 * not wait. So the manager who is standing next to them can set a password
 * and read it out.
 *
 * WHAT STOPS IT BEING AN ESCALATION
 *
 * Three checks, in this order:
 *   1. the caller holds staff.manage — the same permission that hires and
 *      deactivates people;
 *   2. the target works at the caller's own restaurant;
 *   3. the target is not more senior than the caller. A manager may reset a
 *      waiter, a cashier or the kitchen. Only an owner may reset a manager,
 *      and nobody may reset an owner this way — an owner uses the emailed
 *      link, because the person who can reset the owner's password can take
 *      the business.
 *
 * The service client is used for exactly one call, after all three checks,
 * and never sees a value from the request body other than the target id.
 */

const RANK: Record<string, number> = {
  owner: 3,
  manager: 2,
  cashier: 1,
  kitchen: 1,
  waiter: 1,
};

/** Readable aloud across a noisy dining room, and still hard to guess. */
function temporaryPassword(): string {
  const words = [
    'tandoor', 'masala', 'cardamom', 'jasmine', 'mango', 'saffron',
    'coriander', 'tamarind', 'pepper', 'ginger', 'almond', 'coconut',
  ];
  const pick = () => words[Math.floor(Math.random() * words.length)];
  const digits = String(Math.floor(Math.random() * 9000) + 1000);
  return `${pick()}-${pick()}-${digits}`;
}

export async function POST(request: Request) {
  const identity = await getStaffIdentity();
  if (!identity) {
    return NextResponse.json({ error: 'Not signed in.' }, { status: 401 });
  }
  if (identity.role !== 'owner' && !identity.permissions.has('staff.manage')) {
    return NextResponse.json({ error: 'You cannot manage staff.' }, { status: 403 });
  }

  let staffId: unknown;
  try {
    ({ staffId } = await request.json());
  } catch {
    return NextResponse.json({ error: 'Malformed request.' }, { status: 400 });
  }
  if (typeof staffId !== 'string' || staffId.length === 0) {
    return NextResponse.json({ error: 'Which staff member?' }, { status: 400 });
  }
  if (staffId === identity.staffId) {
    return NextResponse.json(
      { error: 'Use the emailed link to change your own password.' },
      { status: 400 },
    );
  }

  const service = createServiceClient();

  const { data: target, error: lookupFailed } = await service
    .from('staff')
    .select('id, restaurant_id, role, full_name, auth_user_id, is_active')
    .eq('id', staffId)
    .maybeSingle();

  if (lookupFailed) {
    return NextResponse.json({ error: lookupFailed.message }, { status: 500 });
  }
  // Same answer for "no such person" and "not your restaurant": the
  // difference would let a manager probe for staff ids elsewhere.
  if (!target || target.restaurant_id !== identity.restaurantId) {
    return NextResponse.json({ error: 'No such staff member here.' }, { status: 404 });
  }
  if (!target.auth_user_id) {
    return NextResponse.json(
      { error: `${target.full_name} has no sign-in yet. Invite them first.` },
      { status: 400 },
    );
  }

  const callerRank = RANK[identity.role] ?? 0;
  const targetRank = RANK[target.role] ?? 0;
  if (target.role === 'owner' || targetRank >= callerRank) {
    const article = /^[aeiou]/.test(target.role) ? 'an' : 'a';
    return NextResponse.json(
      { error: `You cannot reset ${article} ${target.role}'s password.` },
      { status: 403 },
    );
  }

  const password = temporaryPassword();
  const { error: setFailed } = await service.auth.admin.updateUserById(
    target.auth_user_id,
    { password },
  );
  if (setFailed) {
    return NextResponse.json({ error: setFailed.message }, { status: 500 });
  }

  // Audited like every other act of authority in this system: who reset
  // whose password, and when. The password itself is never written down.
  //
  // The column names are entity_table and reason, not entity_type and
  // summary. An insert naming columns that do not exist fails, and because
  // nothing here reads the result it would have failed in silence — which,
  // in the one table whose entire purpose is that nothing happens in
  // silence, is worse than not auditing at all. Hence the check below.
  const { error: auditFailed } = await service.from('audit_logs').insert({
    restaurant_id: identity.restaurantId,
    branch_id: identity.branchId,
    actor_kind: 'staff',
    actor_staff_id: identity.staffId,
    actor_label: identity.fullName,
    action: 'staff.password_reset',
    entity_table: 'staff',
    entity_id: target.id,
    reason: `${identity.fullName} set a new password for ${target.full_name}`,
  });

  return NextResponse.json({
    password,
    name: target.full_name,
    note: 'Shown once. Ask them to change it after they sign in.',
    // The password has already changed by this point, so this is reported
    // rather than thrown: the manager needs to know the reset worked, and
    // separately that the record of it did not.
    ...(auditFailed ? { auditWarning: `Not recorded in the audit log: ${auditFailed.message}` } : {}),
  });
}
