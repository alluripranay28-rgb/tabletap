import test from 'node:test';
import assert from 'node:assert/strict';
import { createRefreshQueue } from '../apps/web/src/lib/refresh-queue.ts';
import { replayPages } from '../apps/web/src/lib/realtime-replay.ts';

test('500 invalidations share one snapshot', async () => {
  let reads = 0;
  const q = createRefreshQueue(async () => { reads++; }, 10);
  for (let i = 0; i < 500; i++) q.invalidate();
  await q.flush();
  assert.equal(reads, 1);
});

test('mutation during an in-flight read waits for the trailing snapshot', async () => {
  let reads = 0, release;
  const q = createRefreshQueue(async () => {
    reads++;
    if (reads === 1) await new Promise(resolve => { release = resolve; });
  }, 10);
  const first = q.flush();
  for (let i = 0; i < 50; i++) q.invalidate();
  let completed = false;
  const afterMutation = q.flush().then(() => { completed = true; });
  assert.equal(reads, 1);
  assert.equal(completed, false);
  release();
  await first;
  await afterMutation;
  assert.equal(reads, 2);
});

test('cancel removes pending invalidations; a new mount can reuse the queue', async () => {
  let reads = 0;
  const q = createRefreshQueue(async () => { reads++; }, 10);
  q.invalidate();
  q.cancelPending();
  await new Promise(resolve => setTimeout(resolve, 30));
  assert.equal(reads, 0);
  await q.flush();
  assert.equal(reads, 1);
});

test('failed snapshot propagates to waiting mutations and next read recovers', async () => {
  let reads = 0;
  const q = createRefreshQueue(async () => {
    if (++reads === 1) throw new Error('offline');
  }, 10);
  await assert.rejects(q.flush(), /offline/);
  await q.flush();
  assert.equal(reads, 2);
});

test('recovery pages through more than 500 rows, including older than a live event', async () => {
  const delivered = [];
  const seen = new Set([1200]); // newer event delivered by broadcast
  let cursor = 0, calls = 0;
  const all = Array.from({ length: 1200 }, (_, i) => ({ id: i + 1 }));
  await replayPages({
    cursor: () => cursor,
    advance: id => { cursor = id; },
    cancelled: () => false,
    read: async (after, limit) => { calls++; return all.filter(r => r.id > after).slice(0, limit); },
    dispatch: row => { if (!seen.has(row.id)) delivered.push(row.id); },
  });
  assert.equal(calls, 3);
  assert.equal(cursor, 1200);
  assert.equal(delivered.length, 1199);
  assert.equal(delivered[0], 1);
});

test('recovery cancellation cannot advance cursor or deliver stale rows', async () => {
  let cursor = 0, cancelled = false;
  await replayPages({
    cursor: () => cursor,
    advance: id => { cursor = id; },
    cancelled: () => cancelled,
    read: async () => { cancelled = true; return [{ id: 1 }]; },
    dispatch: () => assert.fail('stale delivery'),
  });
  assert.equal(cursor, 0);
});

test('recovery failure retains last completed page for retry', async () => {
  let cursor = 0;
  await assert.rejects(replayPages({
    cursor: () => cursor,
    advance: id => { cursor = id; },
    cancelled: () => false,
    read: async after => {
      if (after) throw new Error('offline');
      return Array.from({ length: 500 }, (_, i) => ({ id: i + 1 }));
    },
    dispatch: () => {},
  }), /offline/);
  assert.equal(cursor, 500);
});
