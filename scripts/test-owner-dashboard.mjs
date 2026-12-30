import test from 'node:test';
import assert from 'node:assert/strict';
import { aggregateDailySales, canPauseTableOrdering } from '../apps/web/src/app/(staff)/owner/dashboard-data.ts';

test('owner overview combines each branch on the same business date', () => {
  const date='2026-12-29';
  const result=aggregateDailySales([
    {business_date:date,paid_invoices:2,total_paise:10000,collected_paise:8000,average_order_paise:4000},
    {business_date:date,paid_invoices:1,total_paise:5000,collected_paise:5000,average_order_paise:5000},
    {business_date:'2026-12-28',paid_invoices:0,total_paise:1000,collected_paise:0,average_order_paise:0},
  ]);
  assert.deepEqual(result[0],{business_date:date,paid_invoices:3,total_paise:15000,collected_paise:13000,average_order_paise:4333});
  assert.equal(result[1].average_order_paise,0);
  assert.deepEqual(aggregateDailySales([]),[]);
});
test('ordering can only be paused or enabled for free tables', () => {
  assert.equal(canPauseTableOrdering({state:'available',current_session_id:null}),true);
  assert.equal(canPauseTableOrdering({state:'available',current_session_id:'active-session'}),false);
  for(const state of ['occupied','reserved','billing_pending','cleaning_required','unavailable']){
    assert.equal(canPauseTableOrdering({state,current_session_id:null}),false);
  }
});
