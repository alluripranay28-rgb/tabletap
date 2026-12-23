import type { SupabaseClient } from '@supabase/supabase-js';
import { log } from './log.ts';

export type ScheduledJob = {
  job_name: string;
  every_seconds: number;
  purpose: string;
};

/**
 * The schedule comes from the database, not from a constant here.
 *
 * A sweep and its interval belong together, and a worker that holds its own
 * copy of the list drifts from the functions it is supposed to call: add a
 * sweep in a migration and this process picks it up on its next restart with
 * no deploy of its own.
 */
export async function loadSchedule(client: SupabaseClient): Promise<ScheduledJob[]> {
  const { data, error } = await client.from('v_job_schedule').select('*');
  if (error) throw new Error(`could not read the job schedule: ${error.message}`);
  return (data ?? []) as ScheduledJob[];
}

/**
 * Run one sweep.
 *
 * `run_job` catches a failing sweep and records it, so an error here means
 * the call itself did not land — the database was unreachable, or the key is
 * wrong. Those two are worth telling apart in the logs, because one is
 * transient and the other will never fix itself.
 */
export async function runJob(client: SupabaseClient, jobName: string): Promise<void> {
  const { data, error } = await client.rpc('run_job', { p_job_name: jobName });

  if (error) {
    log.error('job could not be started', { job: jobName, reason: error.message });
    return;
  }

  const result = (data ?? {}) as { outcome?: string; error?: string; affected?: number } & Record<
    string,
    unknown
  >;

  if (result.outcome === 'failed') {
    log.error('job failed', { job: jobName, reason: result.error, run: result.run_id });
    return;
  }

  // Only worth a line when it did something. A sweep that runs every thirty
  // seconds and finds nothing would otherwise bury everything else.
  const { outcome, run_id, ...detail } = result;
  void outcome;
  if (Number(detail.affected ?? 0) > 0) {
    log.info('job did work', { job: jobName, run: run_id, ...detail });
  }
}
