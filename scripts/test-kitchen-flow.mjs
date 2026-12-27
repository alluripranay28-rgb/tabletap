import test from 'node:test';
import assert from 'node:assert/strict';
import { nextKitchenStatus, ageMinutes, overdueMinutes, groupKitchenItems, acquireKitchenItems, runKitchenBatch } from '../apps/web/src/app/(staff)/kitchen/workflow.ts';

const now = Date.parse('2026-01-01T12:10:00Z');
const row = {order_id:'o1', order_item_id:'i1', status:'preparing', age_minutes:2, minutes_overdue:0, estimated_ready_at:'2026-01-01T12:08:00Z', placed_at:'2026-01-01T12:00:00Z'};
test('only valid forward kitchen transitions are offered', () => {
  for (const s of ['pending','accepted']) assert.equal(nextKitchenStatus(s),'preparing');
  assert.equal(nextKitchenStatus('preparing'),'ready');
  for (const s of ['ready','served','cancelled','unknown']) assert.equal(nextKitchenStatus(s),null);
});
test('timers tick locally; ready dishes never appear overdue', () => {
  assert.equal(ageMinutes(row,now,now),10);
  assert.equal(overdueMinutes(row,now,now),2);
  assert.equal(overdueMinutes({...row,status:'ready'},now,now),0);
  assert.equal(ageMinutes({...row,placed_at:null},now+120000,now),4);
  assert.equal(overdueMinutes({...row,estimated_ready_at:null,minutes_overdue:3},now+120000,now),5);
});
test('group uses order ID, not potentially duplicate table labels', () => {
  const groups=groupKitchenItems([row,{...row,order_item_id:'i2'},{...row,order_id:'o2',order_item_id:'i3'}]);
  assert.deepEqual(groups.map(([id,rows])=>[id,rows.length]),[['o1',2],['o2',1]]);
});
test('synchronous locks prevent overlapping clicks without partially locking', () => {
  const locks=new Set();
  assert.equal(acquireKitchenItems(locks,['a','b']),true);
  assert.equal(acquireKitchenItems(locks,['b','c']),false);
  assert.equal(locks.has('c'),false);
  locks.delete('b');
  assert.equal(acquireKitchenItems(locks,['b']),true);
});
test('bulk operations wait for every item, report partial errors and cap concurrency',async()=>{
  let active=0, max=0;
  const rows=[1,2,3,4,5,6,7];
  const results=await runKitchenBatch(rows,async i=>{
    active++; max=Math.max(max,active);
    await new Promise(r=>setTimeout(r,1));
    active--; if(i===2)throw Error('stale'); 
  },99);
  assert.equal(max,4);
  assert.deepEqual(results.map(r=>r.ok),[true,false,true,true,true,true,true]);
  assert.equal(active,0);
});
