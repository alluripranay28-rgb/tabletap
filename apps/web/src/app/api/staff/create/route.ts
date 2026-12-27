import { NextResponse } from 'next/server';
import { apiLimit, apiReply, limited, readJson, UUID } from '@/lib/api-protection';
import { getStaffIdentity } from '@/lib/auth';
import { createServiceClient } from '@/lib/supabase/service';
import { temporaryPassword, RANK } from '@/lib/temporary-password';

/**
 * Hiring somebody: an owner or a manager creating a sign-in for a new
 * member of their own team.
 *
 * WHY THIS IS A SERVER ROUTE
 *
 * Creating an auth user needs the service key, and the service key bypasses
 * every row-level policy in the database. So the tenancy rules that RLS
 * would normally enforce have to be written out here, before the service
 * client is touched at all:
 *
 *   1. the caller holds staff.manage, the permission that hires and
 *      deactivates people, or is the owner;
 *   2. the new person is created at the caller's own restaurant — the
 *      restaurant id comes from the caller's session, never from the
 *      request body, so there is nothing to tamper with;
 *   3. the branch, if one is named, belongs to that restaurant;
 *   4. the role is below the caller's own. A manager may hire a waiter, a
 *      cashier or the kitchen. Only an owner may make a manager. Nobody
 *      makes an owner here.
 *
 * WHY IT HANDS BACK A PASSWORD
 *
 * The same reason /api/staff/reset-password does, and it is the same
 * decision: a new waiter's registered address is often the owner's, or a
 * mailbox nobody opens. An emailed invitation they never receive is not an
 * invitation. So the manager standing next to them reads out the temporary password,
 * once, and the new person changes it from their own account screen.
 *
 * WHY THE ROLLBACK MATTERS
 *
 * The auth user and the staff row are created by two calls that cannot be
 * one transaction. If the second fails, the first has already made a login
 * that belongs to nobody — an account with no restaurant, no role and no
 * audit trail. So a failed staff insert deletes the auth user it was for.
 */

/** Roles that may be created here. 'owner' is deliberately absent. */
const CREATABLE = ['manager', 'cashier', 'kitchen', 'waiter'] as const;
type CreatableRole = (typeof CREATABLE)[number];

function isCreatable(value: unknown): value is CreatableRole {
  return typeof value === 'string' && (CREATABLE as readonly string[]).includes(value);
}

export async function POST(request: Request) {
  const incoming = apiLimit('staff-create', 'incoming', 300);
  if (incoming) return limited(incoming);
  const identity = await getStaffIdentity();
  if (!identity) {
    return NextResponse.json({ error: 'Not signed in.' }, { status: 401 });
  }
  if (identity.role !== 'owner' && !identity.permissions.has('staff.manage')) {
    return NextResponse.json({ error: 'You cannot manage staff.' }, { status: 403 });
  }

  const retry = apiLimit('staff-create-actor', identity.staffId, 30);
  if (retry) return limited(retry);
  const parsed = await readJson(request, 4096);
  if ('error' in parsed) return apiReply({ error: parsed.error }, parsed.status);
  const body = parsed.value;

  const fullName = typeof body.fullName === 'string' ? body.fullName.trim() : '';
  const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
  const phone = typeof body.phone === 'string' ? body.phone.trim() : '';
  const role = body.role;
  const branchId = typeof body.branchId === 'string' && body.branchId ? body.branchId : null;

  if (fullName.length < 2 || fullName.length > 200) {
    return NextResponse.json({ error: 'Enter the person’s name.' }, { status: 400 });
  }
  // Deliberately loose. The authority on whether an address exists is the
  // mail that reaches it, not a regular expression, and a strict pattern
  // here would reject real addresses and block a hire on a busy evening.
  if (email.length > 320 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return NextResponse.json({ error: 'Enter an email address they can sign in with.' }, { status: 400 });
  }
  if (phone.length > 64 || (branchId && !UUID.test(branchId)))
    return apiReply({ error: 'Invalid staff details.' }, 400);
  if (!isCreatable(role)) {
    return NextResponse.json(
      { error: 'Choose a role: manager, cashier, kitchen or waiter.' },
      { status: 400 },
    );
  }

  const callerRank = RANK[identity.role] ?? 0;
  const newRank = RANK[role] ?? 0;
  if (newRank >= callerRank) {
    return NextResponse.json(
      { error: `You cannot create a ${role}.` },
      { status: 403 },
    );
  }

  const service = createServiceClient();

  // A waiter without a branch has no floor to work, and the assignment
  // logic would never route a table to them.
  if (role === 'waiter' && !branchId) {
    return NextResponse.json({ error: 'A waiter needs a branch.' }, { status: 400 });
  }
  if (branchId) {
    const { data: branch } = await service
      .from('branches')
      .select('id, restaurant_id')
      .eq('id', branchId)
      .maybeSingle();
    if (!branch || branch.restaurant_id !== identity.restaurantId) {
      return NextResponse.json({ error: 'No such branch here.' }, { status: 400 });
    }
  }

  // Caught here so the answer names the person, rather than letting the
  // auth service reject the address with wording a manager cannot act on.
  const { data: already } = await service
    .from('staff')
    .select('id, full_name, is_active')
    .eq('restaurant_id', identity.restaurantId)
    .eq('email', email)
    .maybeSingle();
  if (already) {
    return NextResponse.json(
      {
        error: already.is_active
          ? `${already.full_name} already uses that address.`
          : `${already.full_name} used that address before. Reactivate them instead of hiring them twice.`,
      },
      { status: 409 },
    );
  }

  const password = temporaryPassword();
  const { data: created, error: authFailed } = await service.auth.admin.createUser({
    email,
    password,
    // There is no mailbox to confirm from; the manager is standing next to
    // them. Without this the account exists but cannot sign in.
    email_confirm: true,
  });
  if (authFailed || !created?.user) {
    return NextResponse.json(
      { error: authFailed?.message ?? 'Could not create the sign-in.' },
      { status: 500 },
    );
  }

  const { data: staffRow, error: insertFailed } = await service
    .from('staff')
    .insert({
      restaurant_id: identity.restaurantId,
      branch_id: branchId,
      auth_user_id: created.user.id,
      role,
      full_name: fullName,
      email,
      phone: phone || null,
      is_active: true,
    })
    .select('id, full_name, role')
    .single();

  if (insertFailed || !staffRow) {
    // The sign-in exists and belongs to nobody. Take it back.
    const { error: cleanupFailed } = await service.auth.admin.deleteUser(created.user.id);
    return NextResponse.json(
      {
        error: insertFailed?.message ?? 'Could not add them to the team.',
        ...(cleanupFailed
          ? { cleanupWarning: `A sign-in was left behind for ${email}: ${cleanupFailed.message}` }
          : {}),
      },
      { status: 500 },
    );
  }

  const { error: auditFailed } = await service.from('audit_logs').insert({
    restaurant_id: identity.restaurantId,
    branch_id: branchId ?? identity.branchId,
    actor_kind: 'staff',
    actor_staff_id: identity.staffId,
    actor_label: identity.fullName,
    action: 'staff.created',
    entity_table: 'staff',
    entity_id: staffRow.id,
    reason: `${identity.fullName} added ${fullName} as ${role}`,
  });

  return NextResponse.json({
    staffId: staffRow.id,
    name: staffRow.full_name,
    role: staffRow.role,
    password,
    note: 'Shown once. Ask them to change it from Your account after they sign in.',
    // Reported rather than thrown: the hire went through, and the manager
    // needs to know that separately from the record of it not being kept.
    ...(auditFailed ? { auditWarning: `Not recorded in the audit log: ${auditFailed.message}` } : {}),
  }, { headers: { 'Cache-Control': 'no-store, private' } });
}
