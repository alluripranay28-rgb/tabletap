import { NextResponse } from 'next/server';
import { createServiceClient } from '@/lib/supabase/service';

export const dynamic = 'force-dynamic';

/**
 * Liveness and readiness for whatever is watching this container.
 *
 * Readiness means "can serve a guest", which needs the database, so this
 * actually touches it rather than returning 200 unconditionally. The query is
 * the cheapest real one available — a count on a tiny, already-cached
 * reference table — because a health check that costs anything runs thousands
 * of times a day.
 *
 * It deliberately reports no version, no table names and no error detail: a
 * health endpoint is reachable from outside and should say whether to send
 * traffic, not describe the system to whoever asks.
 */
export async function GET() {
  const startedAt = Date.now();

  try {
    const supabase = createServiceClient();
    const { error } = await supabase
      .from('units_of_measure')
      .select('code', { count: 'exact', head: true })
      .limit(1);

    if (error) {
      return NextResponse.json(
        { status: 'degraded', database: 'unreachable' },
        { status: 503, headers: { 'cache-control': 'no-store' } },
      );
    }

    return NextResponse.json(
      { status: 'ok', database: 'ok', latency_ms: Date.now() - startedAt },
      { headers: { 'cache-control': 'no-store' } },
    );
  } catch {
    // Most often a missing environment variable, which is a deploy problem
    // rather than a database one. Either way: do not send traffic here.
    return NextResponse.json(
      { status: 'degraded', database: 'unknown' },
      { status: 503, headers: { 'cache-control': 'no-store' } },
    );
  }
}
