import { NextResponse } from 'next/server';
import { apiLimit, apiReply, isCrossOrigin, limited } from '@/lib/api-protection';
import { getStaffIdentity } from '@/lib/auth';
import { createServiceClient } from '@/lib/supabase/service';
import { staffResetPassword } from '@/lib/temporary-password';
import { staffResetDenial, readStaffResetRequest } from '@/lib/staff-password-reset';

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
 * The privileged Auth update occurs only after all checks. The target lookup
 * is scoped to the caller’s restaurant and the audit record contains no password.
 */

export async function POST(request: Request) {
  const incoming = apiLimit('staff-reset', 'incoming', 300);
  if (incoming) return limited(incoming);
  if (isCrossOrigin(request)) return apiReply({ error: 'Cross-origin request refused.' }, 403);
  const identity = await getStaffIdentity();
  if (!identity) {
    return NextResponse.json({ error: 'Not signed in.' }, { status: 401 });
  }
  if (identity.role !== 'owner' && !identity.permissions.has('staff.manage')) {
    return NextResponse.json({ error: 'You cannot manage staff.' }, { status: 403 });
  }

  const retry = apiLimit('staff-reset-actor', identity.staffId, 20);
  if (retry) return limited(retry);
  const parsed = await readStaffResetRequest(request);
  if ('error' in parsed) return NextResponse.json({ error: parsed.error }, { status: parsed.status });
  const { staffId } = parsed;
  const targetRetry = apiLimit('staff-reset-target', identity.staffId + ':' + staffId, 5);
  if (targetRetry) return limited(targetRetry);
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
    .eq('restaurant_id', identity.restaurantId)
    .maybeSingle();

  if (lookupFailed) {
    return NextResponse.json({ error: 'Could not verify the staff member.' }, { status: 500 });
  }
  // Same answer for a missing person and another restaurant, and no
  // privileged Auth call until the shared authorization rule passes.
  const denial = staffResetDenial(identity, target);
  if (denial) return NextResponse.json({ error: denial.error }, { status: denial.status });
  if (!target?.auth_user_id) return NextResponse.json({ error: 'No sign-in.' }, { status: 400 });

  const password = staffResetPassword();
  const { error: setFailed } = await service.auth.admin.updateUserById(
    target.auth_user_id,
    { password },
  );
  if (setFailed) {
    return NextResponse.json({ error: 'Could not reset the password. Please try again.' }, { status: 500 });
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
    ...(auditFailed ? { auditWarning: 'The password was changed, but the audit record could not be saved. Contact support.' } : {}),
  }, { headers: { 'Cache-Control': 'no-store, private' } });
}
