import { apiLimit, apiReply, limited, readJson, UUID } from '@/lib/api-protection';
import { agentFromRequest, unauthorised } from '../_auth';

export const dynamic = 'force-dynamic';

/**
 * GET  — the agent asks for work.
 * POST — the agent says how it went.
 *
 * Pull, not push. The printer sits on a shop-floor network behind whatever
 * router the restaurant happens to have; nothing out here can open a
 * connection to it. So the agent reaches out, and claim_print_jobs hands it
 * work exclusively — two agents on one printer cannot both take the same
 * docket.
 */
export async function GET(request: Request) {
  const incoming = apiLimit('print-jobs', 'incoming', 12_000);
  if (incoming) return limited(incoming);
  const who = await agentFromRequest(request);
  if (!who) return unauthorised();
  const retry = apiLimit('print-agent-jobs', who.agentId, 600);
  if (retry) return limited(retry);

  const limit = Number(new URL(request.url).searchParams.get('limit') ?? 10);
  const { data, error } = await who.supabase.rpc('claim_print_jobs', {
    p_agent_id: who.agentId,
    p_limit: Number.isFinite(limit) ? Math.min(Math.max(Math.floor(limit), 1), 50) : 10,
  });
  if (error) return apiReply({ error: 'Could not claim print jobs.' }, 500);
  return apiReply({ jobs: data ?? [] });
}

export async function POST(request: Request) {
  const incoming = apiLimit('print-jobs', 'incoming', 12_000);
  if (incoming) return limited(incoming);
  const who = await agentFromRequest(request);
  if (!who) return unauthorised();
  const retry = apiLimit('print-agent-jobs', who.agentId, 600);
  if (retry) return limited(retry);

  const parsed = await readJson(request, 8192);
  if ('error' in parsed) return apiReply({ error: parsed.error }, parsed.status);
  const body = parsed.value;
  if (typeof body.job_id !== 'string' || !UUID.test(body.job_id) || typeof body.ok !== 'boolean' ||
      (body.error_code != null && (typeof body.error_code !== 'string' || body.error_code.length > 128)) ||
      (body.error_detail != null && (typeof body.error_detail !== 'string' || body.error_detail.length > 4096)))
    return apiReply({ error: 'Invalid print report.' }, 400);

  const { data, error } = await who.supabase.rpc('report_print_job_for_agent', {
    p_agent_id: who.agentId,
    p_job_id: body.job_id,
    p_ok: body.ok === true,
    p_error_code: body.error_code ?? null,
    p_error_detail: body.error_detail ?? null,
  });
  if (error) return apiReply({ error: 'Could not report print job.' }, error.code === '42501' ? 404 : error.code === '55000' ? 409 : 500);
  return apiReply(data ?? {});
}
