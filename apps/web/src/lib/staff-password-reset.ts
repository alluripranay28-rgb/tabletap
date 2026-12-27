// Shared, client-safe privilege rule. The API is still the authority.
export const STAFF_RANK: Readonly<Record<string, number>> = {
  owner: 3, manager: 2, cashier: 1, kitchen: 1, waiter: 1,
};

export function canResetStaffPassword(callerRole: string, targetRole: string): boolean {
  const caller = Object.hasOwn(STAFF_RANK, callerRole) ? STAFF_RANK[callerRole] ?? 0 : 0;
  const target = Object.hasOwn(STAFF_RANK, targetRole) ? STAFF_RANK[targetRole] ?? 0 : 0;
  return target > 0 && caller > target && targetRole !== 'owner';
}

type ResetActor = { staffId: string; restaurantId: string; role: string };
type ResetTarget = { id: string; restaurant_id: string; role: string; auth_user_id: string | null; full_name: string };
export function staffResetDenial(actor: ResetActor, target: ResetTarget | null): { error: string; status: number } | null {
  if (!target || target.restaurant_id !== actor.restaurantId)
    return { error: 'No such staff member here.', status: 404 };
  if (target.id === actor.staffId)
    return { error: 'Use the emailed link to change your own password.', status: 400 };
  if (!canResetStaffPassword(actor.role, target.role))
    return { error: 'You cannot reset this staff member’s password.', status: 403 };
  if (!target.auth_user_id)
    return { error: `${target.full_name} has no sign-in yet. Invite them first.`, status: 400 };
  return null;
}

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const maxBytes = 1024;
type ResetRequest = { staffId: string } | { error: string; status: number };

/** Only a small JSON body and the target ID are accepted. No credentials,
 * restaurant IDs or role claims are accepted from the browser. */
export async function readStaffResetRequest(request: Request): Promise<ResetRequest> {
  const site = request.headers.get('sec-fetch-site');
  if (site && site !== 'same-origin' && site !== 'none')
    return { error: 'Cross-origin request refused.', status: 403 };
  if (request.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() !== 'application/json')
    return { error: 'Expected JSON.', status: 415 };
  const length = request.headers.get('content-length');
  if (length !== null && (!/^\d+$/.test(length) || Number(length) > maxBytes))
    return { error: 'Request too large.', status: 413 };
  if (!request.body) return { error: 'Malformed request.', status: 400 };
  const reader = request.body.getReader();
  let size = 0, body = '';
  const decoder = new TextDecoder('utf-8', { fatal: true });
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) {
        void reader.cancel().catch(() => {});
        return { error: 'Request too large.', status: 413 };
      }
      body += decoder.decode(value, { stream: true });
    }
    const parsed: unknown = JSON.parse(body + decoder.decode());
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) ||
        Object.keys(parsed).length !== 1 || !('staffId' in parsed) ||
        typeof parsed.staffId !== 'string' || !uuid.test(parsed.staffId))
      return { error: 'Which staff member?', status: 400 };
    return { staffId: parsed.staffId.toLowerCase() };
  } catch {
    return { error: 'Malformed request.', status: 400 };
  } finally {
    reader.releaseLock();
  }
}
