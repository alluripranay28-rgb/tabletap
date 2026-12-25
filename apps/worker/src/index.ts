import { createClient } from '@supabase/supabase-js';
import { env } from './env.ts';
import { log } from './log.ts';
import { loadSchedule, runJob, type ScheduledJob } from './jobs.ts';
import { pushPosSyncs } from './pos.ts';
import { sendQueuedPush } from './push.ts';
import { forgetConnectionCache, sendQueuedWhatsApp } from './whatsapp.ts';

/**
 * TableTap's job runner.
 *
 * Five requirements need something that runs on a clock — reminders and
 * escalation (15), the WhatsApp sender (33, 34), event retention (7),
 * subscription lifecycle and billing (58, 59) and low-stock alerts (50) —
 * and until this process exists they are schema that does nothing.
 *
 * What it is not: a queue consumer. There is no job table to pull from. Each
 * sweep is a SQL function that finds what is overdue by querying for it, so a
 * run that is missed is made up by the next one rather than lost, and the
 * worker holds no state worth keeping. It can be killed at any instant.
 *
 * Why that matters here: this restarts cleanly, two of them running at once
 * do no harm beyond wasted work, and there is nothing to drain on shutdown.
 * Every sweep is idempotent for exactly this reason.
 *
 * Run it with `npm start`, or `npm run once` for a single pass — which is
 * what a cron entry or a Supabase scheduled function would call instead of
 * leaving this resident.
 */

const client = createClient(env.supabaseUrl, env.serviceRoleKey, {
  auth: { persistSession: false, autoRefreshToken: false },
});

/** The WhatsApp pass is not in v_job_schedule, because it is not a sweep. */
const WHATSAPP_EVERY_SECONDS = 20;
const PUSH_EVERY_SECONDS = 10;

let stopping = false;

async function pass(due: { job: ScheduledJob; nextAt: number }[], now: number): Promise<void> {
  for (const entry of due) {
    if (stopping) return;
    if (now < entry.nextAt) continue;
    await runJob(client, entry.job.job_name);
    entry.nextAt = Date.now() + entry.job.every_seconds * 1000;
  }
}

async function main(): Promise<void> {
  const once = process.argv.includes('--once');

  const schedule = await loadSchedule(client);
  if (schedule.length === 0) {
    log.warn('the schedule is empty — is migration 0030 applied?');
  }

  log.info('worker starting', {
    jobs: schedule.map((j) => `${j.job_name}/${j.every_seconds}s`),
    whatsapp: env.whatsappToken ? 'enabled' : 'no token — sender is off',
    mode: once ? 'single pass' : 'resident',
  });

  if (once) {
    // Everything, regardless of interval: whoever called this is the clock.
    for (const job of schedule) await runJob(client, job.job_name);
    await sendQueuedWhatsApp(client);
    await pushPosSyncs(client);
    await sendQueuedPush(client);
    log.info('single pass complete');
    return;
  }

  // Staggered, so a restart does not fire six sweeps in the same instant and
  // then nothing for an hour.
  const due = schedule.map((job, i) => ({ job, nextAt: Date.now() + i * 2_000 }));
  let whatsappNextAt = Date.now();
  // Push drains on its own, much shorter clock. A WhatsApp receipt arriving
  // a minute late is a receipt; a waiter told a minute late that table four
  // has been waiting is a waiter who already walked past it.
  let pushNextAt = Date.now();

  // Wake the durable queue on committed notification inserts. The existing
  // scheduled sweep remains a recovery path if Realtime disconnects.
  let pushBusy = false;
  let pushPending = false;
  async function wakePush(): Promise<void> {
    pushPending = true;
    if (pushBusy || stopping) return;
    pushBusy = true;
    try {
      while (pushPending && !stopping) {
        pushPending = false;
        await runJob(client, 'push_queue');
        await sendQueuedPush(client);
      }
    } catch (cause) {
      log.error('push wake failed', { reason: cause instanceof Error ? cause.message : String(cause) });
    } finally {
      pushBusy = false;
    }
  }
  const pushChannel = client.channel('worker-push-wake')
    .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'notifications' }, () => {
      void wakePush();
    })
    .subscribe((status) => {
      if (status === 'SUBSCRIBED') void wakePush();
      else log.warn('push realtime status', { status });
    });

  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.on(signal, () => {
      if (stopping) process.exit(130);
      stopping = true;
      log.info('stopping after the current pass', { signal });
    });
  }

  while (!stopping) {
    const now = Date.now();
    try {
      await pass(due, now);

      if (!stopping && now >= whatsappNextAt) {
        forgetConnectionCache();
        await sendQueuedWhatsApp(client);
        // Same tick as the WhatsApp drain: both are "carry queued rows out of
        // the database", and a bill reaching the POS a minute after it is
        // settled is well within what an accountant notices.
        await pushPosSyncs(client);
        whatsappNextAt = Date.now() + WHATSAPP_EVERY_SECONDS * 1000;
      }

      if (!stopping && now >= pushNextAt) {
        void wakePush();
        pushNextAt = Date.now() + PUSH_EVERY_SECONDS * 1000;
      }
    } catch (cause) {
      // The loop itself must not die: a sweep's own failure is already caught
      // and recorded by run_job, so reaching here means the connection went,
      // and the next tick is the right place to find out whether it is back.
      log.error('pass failed', {
        reason: cause instanceof Error ? cause.message : String(cause),
      });
    }

    await sleep(1_000);
  }

  await client.removeChannel(pushChannel);
  while (pushBusy) await sleep(100);
  log.info('worker stopped');
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

main().catch((cause) => {
  log.error('worker could not start', {
    reason: cause instanceof Error ? cause.message : String(cause),
  });
  process.exit(1);
});
