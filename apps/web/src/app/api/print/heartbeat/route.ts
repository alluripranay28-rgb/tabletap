import { NextResponse } from 'next/server';
import { agentFromRequest, unauthorised } from '../_auth';

export const dynamic = 'force-dynamic';

/**
 * The agent says it is still there.
 *
 * Worth having on its own rather than relying on job claims: a restaurant
 * with nothing to print for an hour would otherwise look exactly like one
 * whose print PC has been switched off, and the owner needs to be able to
 * tell those apart before the dinner rush rather than during it.
 */
export async function POST(request: Request) {
  const who = await agentFromRequest(request);
  if (!who) return unauthorised();

  let body: { version?: string; error?: string } = {};
  try {
    body = await request.json();
  } catch {
    // A heartbeat with no body is still a heartbeat.
  }

  const { data, error } = await who.supabase.rpc('print_agent_heartbeat', {
    p_agent_id: who.agentId,
    p_version: body.version ?? null,
    p_error: body.error ?? null,
  });
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json(data ?? {});
}
