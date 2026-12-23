import { NextResponse } from 'next/server';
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
  const who = await agentFromRequest(request);
  if (!who) return unauthorised();

  const limit = Number(new URL(request.url).searchParams.get('limit') ?? 10);
  const { data, error } = await who.supabase.rpc('claim_print_jobs', {
    p_agent_id: who.agentId,
    p_limit: Number.isFinite(limit) ? Math.min(Math.max(limit, 1), 50) : 10,
  });
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ jobs: data ?? [] });
}

export async function POST(request: Request) {
  const who = await agentFromRequest(request);
  if (!who) return unauthorised();

  let body: { job_id?: string; ok?: boolean; error_code?: string; error_detail?: string };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: 'expected JSON' }, { status: 400 });
  }
  if (!body.job_id) return NextResponse.json({ error: 'job_id is required' }, { status: 400 });

  const { data, error } = await who.supabase.rpc('report_print_job', {
    p_job_id: body.job_id,
    p_ok: body.ok === true,
    p_error_code: body.error_code ?? null,
    p_error_detail: body.error_detail ?? null,
  });
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json(data ?? {});
}
