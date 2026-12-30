import assert from 'node:assert/strict';
import test from 'node:test';
import {canViewHistory,parseHistoryFilters,paymentLabel,HISTORY_PAGE_SIZE} from '../apps/web/src/lib/transaction-history.ts';
const parse=(o)=>parseHistoryFilters(new URLSearchParams(o));
test('history uses role and existing financial permissions',()=>{
  for(const role of ['manager','cashier']) {
    assert.equal(canViewHistory({role,permissions:new Set(['bill.generate'])}),true);
    assert.equal(canViewHistory({role,permissions:new Set(['reports.view'])}),true);
    assert.equal(canViewHistory({role,permissions:new Set()}),false);
  }
  assert.equal(canViewHistory({role:'owner',permissions:new Set()}),true);
  for(const role of ['waiter','kitchen']) assert.equal(canViewHistory({role,permissions:new Set(['bill.generate','reports.view'])}),false);
  assert.equal(canViewHistory(null),false);
});
test('filters accept deterministic UTC bounds and reject malformed/reversed values',()=>{
  const from='2025-06-05T10:30:00.000Z',to='2025-06-05T10:31:00.000Z';
  assert.equal(parse({from,to,page:'2',method:'upi'}).page,2);
  assert.equal(parse({from,to}).from,from);
  for(const invalid of [{from:to,to:from},{from:'invalid'},{page:'-1'},{page:'2001'},{branch:'bad'},{receipt:'bad'},{method:'unknown'},{field:'bad'},{search:'x'.repeat(81)}]) assert.equal(parse(invalid),null);
  assert.equal(parse({from}).from,from);
  assert.equal(HISTORY_PAGE_SIZE,50);
  assert.equal(paymentLabel('upi'),'UPI');
});
