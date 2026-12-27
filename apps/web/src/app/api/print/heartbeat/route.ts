import { apiLimit, apiReply, limited, readJson } from '@/lib/api-protection';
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
  const incoming = apiLimit('print-heartbeat', 'incoming', 12_000);
  if (incoming) return limited(incoming);
  const who = await agentFromRequest(request);
  if (!who) return unauthorised();
  const retry = apiLimit('print-agent-heartbeat', who.agentId, 120);
  if (retry) return limited(retry);

  // A heartbeat with no body is still valid; nonempty bodies must be bounded JSON.
  const parsed = await readJson(request, 8192, true);
  if ('error' in parsed) return apiReply({ error: parsed.error }, parsed.status);
  const body = parsed.value;
  if ((body.version != null && (typeof body.version !== 'string' || body.version.length > 128)) ||
      (body.error != null && (typeof body.error !== 'string' || body.error.length > 4096)))
    return apiReply({ error: 'Invalid heartbeat.' }, 400);

  const { data, error } = await who.supabase.rpc('print_agent_heartbeat', {
    p_agent_id: who.agentId,
    p_version: body.version ?? null,
    p_error: body.error ?? null,
  });
  if (error) return apiReply({ error: 'Could not record heartbeat.' }, 500);
  return apiReply(data ?? {});
}
