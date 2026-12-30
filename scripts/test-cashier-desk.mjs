import test from 'node:test';
import assert from 'node:assert/strict';
import { buildDeskTiles, filterSession, dailyTotals, businessDate, cashierEventTargets } from '../apps/web/src/app/(staff)/cashier/desk-data.ts';

const floor=(id,label,session,state='occupied',branch='a')=>({table_id:id,label,branch_id:branch,zone:null,state,ordering_disabled:false,session_id:session,running_total_paise:800,items_total:2,items_outstanding:0});
const invoice=(id,session,label,balance=700)=>({invoice_id:id,session_id:session,table_label:label,balance_paise:balance});
test('physical tables with identical labels are scoped by session, not labels; split/partial balances are server supplied',()=>{
  const floors=[floor('1','5','s1'),floor('2','5','s2','occupied','b')];
  const invoices=[invoice('i1','s1','5',400),invoice('i2','s1','5',100),invoice('i3','s2','5',900)];
  const tiles=buildDeskTiles(floors,invoices,[],[],[]);
  assert.equal(tiles.length,2);
  assert.equal(tiles[0].amount,500);
  assert.equal(tiles[1].amount,900);
  assert.deepEqual(filterSession(invoices,tiles[0]).map(x=>x.invoice_id),['i1','i2']);
  assert.equal(filterSession(invoices,null).length,3);
});
test('takeaway and payment-only sessions remain actionable without physical tables',()=>{
  const tiles=buildDeskTiles([], [invoice('i1','takeaway','Takeaway',1200)],[],[{session_id:'claim',amount_paise:550,status:'awaiting_verification'}],[{session_id:'cash',amount_due_paise:400}]);
  assert.equal(tiles.length,3);
  assert.equal(tiles[0].amount,1200);
  assert.equal(tiles[1].amount,550);
  assert.equal(tiles[2].amount,400);
});
test('free/paused tables and new sessions are distinct; stale selections cannot follow a changed session',()=>{
  const a=buildDeskTiles([floor('1','1',null,'available'),{...floor('2','2',null,'available'),ordering_disabled:true}],[],[],[],[]);
  assert.equal(a[0].status,'free');
  assert.equal(a[1].status,'other');
  assert.deepEqual(filterSession([invoice('i','s','1')],a[0]),[]);
  const b=buildDeskTiles([floor('1','1','new')],[],[],[],[]);
  assert.notEqual(a[0].key,b[0].key);
});
test('daily totals count verified collections and invoices using branch local calendar dates',()=>{
  const now=new Date('2026-12-29T20:00:00Z');
  assert.equal(businessDate(now,'Asia/Kolkata'),'2026-12-30');
  assert.equal(businessDate(now,'America/New_York'),'2026-12-29');
  const branches=[{id:'a',name:'A',timezone:'Asia/Kolkata'},{id:'b',name:'B',timezone:'America/New_York'}];
  assert.deepEqual(dailyTotals(now,branches,[
    {branch_id:'a',business_date:'2026-12-30',paid_invoices:2},
    {branch_id:'a',business_date:'2026-12-29',paid_invoices:8},
    {branch_id:'b',business_date:'2026-12-29',paid_invoices:3},
  ],[
    {branch_id:'a',business_date:'2026-12-30',collected_paise:1300},
    {branch_id:'a',business_date:'2026-12-30',collected_paise:500},
    {branch_id:'b',business_date:'2026-12-29',collected_paise:200},
    {branch_id:'unrelated',business_date:'2026-12-29',collected_paise:800},
  ]),{collectedPaise:2000,paidInvoices:5});
});

test('unclaimed requests on closed bills never create phantom tiles, legitimate claims remain',()=>{
  const payments=[{session_id:'closed',invoice_id:'paid',status:'requested',amount_paise:187000},{session_id:'claim',status:'awaiting_verification',amount_paise:60000}];
  const tiles=buildDeskTiles([],[],[],payments,[]);
  assert.equal(tiles.length,1);
  assert.equal(tiles[0].sessionId,'claim');
  assert.equal(buildDeskTiles([], [invoice('paid','closed','7',100)],[],payments,[]).length,2);
  const active=buildDeskTiles([floor('t','7','closed')],[],[],payments,[]);
  assert.equal(active.find(t=>t.sessionId==='closed').status,'dining');
});

test('takeaway changes bypass all billing reads except a verified payment; all existing billing events retain refresh',()=>{
  for(const k of ['order.takeaway_placed','order.takeaway_status']) assert.deepEqual(cashierEventTargets(k),{tickets:true,billing:false});
  assert.deepEqual(cashierEventTargets('payment.takeaway_verified'),{tickets:true,billing:true});
  for(const k of ['bill.requested','invoice.issued','payment.claimed','item.ready','order.placed','table.changed','session.closed','shift.opened','cash.requested','cleaning.done']) assert.deepEqual(cashierEventTargets(k),{tickets:false,billing:true});
  assert.deepEqual(cashierEventTargets('unknown'),{tickets:false,billing:false});
});
