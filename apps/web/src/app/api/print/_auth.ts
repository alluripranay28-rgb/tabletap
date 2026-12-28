import 'server-only';
import { createServiceClient } from '@/lib/supabase/service';
import { apiReply } from '@/lib/api-protection';

/**
 * Authenticating a print agent.
 *
 * Everything else in this project is a person in a browser or a guest with a
 * session token. A print agent is neither: it is a small program sitting on
 * a PC next to the thermal printer, with no Supabase user to be. So it
 * presents an API key, and these routes are where that key becomes an
 * identity.
 *
 * The key is never compared in JavaScript. app.print_agent_for_key hashes it
 * and looks for the digest, so a wrong key is a miss in an index rather than
 * a string comparison here, and the key itself is not something this process
 * has to hold or log.
 */
export async function agentFromRequest(request: Request) {
  const header = request.headers.get('authorization') ?? '';
  const key = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
  if (!key || key.length > 256) return null;

  const supabase = createServiceClient();
  const { data, error } = await supabase.rpc('print_agent_for_key', { p_key: key });
  // A failure here is the server's, not the agent's. Returning null would
  // tell a correctly configured agent that its key is wrong and send whoever
  // is holding a receipt printer looking for the wrong problem.
  if (error) throw new Error(`could not resolve the agent key: ${error.message}`);
  return typeof data === 'string' && data ? { agentId: data, supabase } : null;
}

/**
 * A function, not a shared constant. A Response body can be read only once,
 * so a single module-level Response is consumed by the first 401 the process
 * serves and every later one arrives with an empty body — which looks to the
 * agent like a broken server rather than a rejected key.
 */
export function unauthorised() {
  return apiReply({ error: 'unknown or inactive agent' }, 401);
}
