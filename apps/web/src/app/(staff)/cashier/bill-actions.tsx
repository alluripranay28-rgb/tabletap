'use client';
import { openPrintDocument } from '@/lib/native-printer';
import { AndroidPrinterSetup } from '@/components/android-printer-setup';

import { useEffect, useRef, useState } from 'react';
import { createClient } from '@/lib/supabase/client';
import { applyBillDiscount, recordCardPayment, voidInvoice } from '@/lib/rpc';
import { formatPaise, parseRupeesToPaise } from '@tabletap/shared';
import { Sheet } from '@/components/sheet';
import { Money } from '@/components/ui';
import type { QueueRow } from './types';

export type BillPermissions = { discount: boolean; void: boolean; card: boolean; transfer: boolean; merge: boolean; shift: boolean };
const button = 'rounded-lg border border-ink-300 px-3 py-2 text-sm font-medium disabled:opacity-40';
const primary = 'pressable rounded-lg bg-[var(--action)] px-4 py-2 text-sm font-semibold text-[var(--on-action)] disabled:opacity-40';
const field = 'w-full rounded-lg border border-ink-300 px-3 py-2 text-sm';

type Line = { description: string; variant_description: string | null; addons_description: string | null; quantity: number; total_paise: number };
type Invoice = { invoice_number: string; restaurant_name_snapshot: string; branch_address_snapshot: string | null; gstin_snapshot: string | null; table_label_snapshot: string; issued_at: string | null; gross_paise: number; bill_discount_paise: number; item_discount_paise: number; tax_paise: number; service_charge_paise: number; rounding_paise: number; total_paise: number; paid_paise: number; balance_paise: number; status: string };

// Browser printing uses immutable invoice snapshots and textContent, not
// interpolated HTML. A printout of an unpaid invoice is never a paid receipt.
async function printInvoice(invoice: Invoice, lines: Line[]) {
  const {doc,finish}=openPrintDocument('billing',invoice.invoice_number);
  const style = doc.createElement('style');
  style.textContent = '@page{margin:5mm}body{font:13px monospace;max-width:320px;margin:20px auto;color:#000}h2{text-align:center}p{margin:6px 0}hr{border:0;border-top:1px dashed #333}';
  doc.head.append(style);
  function line(value: string, heading=false) {
    const el=doc.createElement(heading?'h2':'p');el.textContent=value;doc.body.append(el);
  }
  line(invoice.restaurant_name_snapshot,true);
  if(invoice.branch_address_snapshot) line(invoice.branch_address_snapshot);
  if(invoice.gstin_snapshot) line('GSTIN: '+invoice.gstin_snapshot);
  line('INVOICE — '+invoice.status.toUpperCase(),true);
  line(invoice.invoice_number+' · '+invoice.table_label_snapshot);
  if(invoice.issued_at) line(new Date(invoice.issued_at).toLocaleString());
  doc.body.append(doc.createElement('hr'));
  for(const row of lines) {
    line(row.quantity+' × '+row.description+(row.variant_description?' / '+row.variant_description:'')+' — '+formatPaise(row.total_paise));
    if(row.addons_description) line(row.addons_description);
  }
  doc.body.append(doc.createElement('hr'));
  line('Gross: '+formatPaise(invoice.gross_paise)); 
  line('Discount: '+formatPaise(Number(invoice.bill_discount_paise)+Number(invoice.item_discount_paise)));
  line('Tax: '+formatPaise(invoice.tax_paise));
  if(Number(invoice.service_charge_paise)) line('Service charge: '+formatPaise(invoice.service_charge_paise));
  if(Number(invoice.rounding_paise)) line('Rounding: '+formatPaise(invoice.rounding_paise));
  line('TOTAL: '+formatPaise(invoice.total_paise));line('Paid: '+formatPaise(invoice.paid_paise));line('Balance: '+formatPaise(invoice.balance_paise));
  await finish();
}

export function CardPaymentForm({ invoiceId, amount, splitId, onDone, onCancel }: {
  invoiceId: string; amount: number; splitId?: string; onDone: () => void; onCancel: () => void;
}) {
  const [client] = useState(createClient);
  const [reference,setReference]=useState('');
  const [confirmed,setConfirmed]=useState(false);
  const [busy,setBusy]=useState(false);
  const lock=useRef(false);
  const [error,setError]=useState('');
  async function submit() {
    if(lock.current || !confirmed || reference.trim().length<4) return;
    lock.current=true;setBusy(true);setError('');
    try { await recordCardPayment(client,invoiceId,amount,reference,splitId);onDone(); }
    catch(e){ setError(e instanceof Error?e.message:'Unable to record payment. Check the transaction history before retrying.'); }
    finally{lock.current=false;setBusy(false);}
  }
  return <div className="space-y-3 rounded-lg border border-ink-200 bg-ink-50 p-3">
    <p className="font-semibold">Card payment · <Money paise={amount}/></p>
    <p className="text-xs text-ink-600">Use only after the external card terminal approves this exact amount. TableTap does not charge a card.</p>
    <label className="block text-sm">Terminal transaction reference<input className={field} value={reference} maxLength={80} onChange={e=>setReference(e.target.value)} placeholder="RRN or terminal reference (not a card number)"/></label>
    <label className="flex items-start gap-2 text-sm"><input type="checkbox" checked={confirmed} onChange={e=>setConfirmed(e.target.checked)}/>I checked the approved transaction and amount.</label>
    {error&&<p role="alert" className="text-sm text-err">{error}</p>}
    <div className="flex flex-wrap gap-2"><button type="button" className={primary} disabled={busy||!confirmed||reference.trim().length<4} onClick={()=>void submit()}>{busy?'Recording…':'Record approved card payment'}</button><button type="button" className={button} disabled={busy} onClick={onCancel}>Cancel</button></div>
  </div>;
}

export type BillMode = 'review'|'discount'|'void'|'card';

export function BillActions({row,permissions,onClose,onDone,refreshKey,inline=false,initialMode='review',onOpen}: {
  row: QueueRow; permissions: BillPermissions; onClose:()=>void; onDone:()=>void; refreshKey:number; inline?:boolean; initialMode?:BillMode; onOpen?:(mode:BillMode)=>void;
}) {
  const [client]=useState(createClient);
  const [data,setData]=useState<{invoice:Invoice;lines:Line[]}|null>(null);
  const [mode,setMode]=useState<BillMode>(initialMode);
  const [kind,setKind]=useState<'percent'|'flat'>('percent');
  const [value,setValue]=useState('');
  const [reason,setReason]=useState('');
  const [error,setError]=useState('');
  const [message,setMessage]=useState('');
  const [busy,setBusy]=useState(false);
  const lock=useRef(false);
  useEffect(()=>{
    let active=true;
    void (async()=>{
      const [i,l]=await Promise.all([
        client.from('invoices').select('invoice_number,restaurant_name_snapshot,branch_address_snapshot,gstin_snapshot,table_label_snapshot,issued_at,gross_paise,bill_discount_paise,item_discount_paise,tax_paise,service_charge_paise,rounding_paise,total_paise,paid_paise,balance_paise,status').eq('id',row.invoice_id).single(),
        client.from('invoice_lines').select('description,variant_description,addons_description,quantity,total_paise').eq('invoice_id',row.invoice_id).order('sort_order'),
      ]);
      if(!active)return;
      if(i.error||l.error||!i.data){setError(i.error?.message??l.error?.message??'Invoice unavailable');setData(null);return;}
      setData({invoice:i.data as Invoice,lines:(l.data??[]) as Line[]});
    })();
    return()=>{active=false;};
  },[client,row.invoice_id,refreshKey]);
  async function mutate(fn:()=>Promise<string>) {
    if(lock.current)return;lock.current=true;setBusy(true);setError('');setMessage('');
    try{setMessage(await fn());setMode('review');setReason('');setValue('');onDone();}
    catch(e){setError(e instanceof Error?e.message:'Action could not be confirmed. Recheck the invoice.');}
    finally{lock.current=false;setBusy(false);}
  }
  const amount=parseRupeesToPaise(value);
  const content = <>
    {error&&<p role="alert" className="mb-3 text-sm text-err">{error}</p>}
    {message&&<p role="status" className="mb-3 text-sm text-ok">{message}</p>}
    {!data?<p className="text-sm text-ink-500">Loading invoice…</p>:<div className="space-y-3">
      <p className="font-semibold">{data.invoice.restaurant_name_snapshot}</p>
      <p className="text-xs text-ink-500">{data.invoice.table_label_snapshot} · {data.invoice.status}</p>
      <ul className="divide-y divide-ink-100">{data.lines.map((line,i)=><li key={i} className="flex justify-between gap-2 py-2 text-sm"><span>{line.quantity} × {line.description}{line.variant_description?' · '+line.variant_description:''}{line.addons_description?' · '+line.addons_description:''}</span><Money paise={line.total_paise}/></li>)}</ul>
      <div className="grid grid-cols-2 gap-2 text-sm"><span>Gross subtotal</span><Money paise={data.invoice.gross_paise}/>{Number(data.invoice.bill_discount_paise)+Number(data.invoice.item_discount_paise)>0&&<><span>Discount</span><Money paise={Number(data.invoice.bill_discount_paise)+Number(data.invoice.item_discount_paise)}/></>}<span>Tax</span><Money paise={data.invoice.tax_paise}/>{Number(data.invoice.service_charge_paise)!==0&&<><span>Service charge</span><Money paise={data.invoice.service_charge_paise}/></>}{Number(data.invoice.rounding_paise)!==0&&<><span>Rounding</span><Money paise={data.invoice.rounding_paise}/></>}<strong>Total</strong><Money paise={data.invoice.total_paise}/><span>Paid</span><Money paise={data.invoice.paid_paise}/><strong>Balance due</strong><Money paise={data.invoice.balance_paise}/></div>
      {mode==='review'&&<div className="flex flex-wrap gap-2">
        <AndroidPrinterSetup kind="billing"/>
        <button type="button" className={button} onClick={()=>void printInvoice(data.invoice,data.lines).catch(e=>setError(e instanceof Error?e.message:'Print unavailable'))}>Print Bill</button>
        {permissions.card&&row.open_splits===0&&row.balance_paise>0&&<button type="button" className={primary} onClick={()=>inline?onOpen?.('card'):setMode('card')}>Card Payment</button>}
        {permissions.discount&&<button type="button" className={button} onClick={()=>inline?onOpen?.('discount'):setMode('discount')}>Apply Discount</button>}
        {permissions.void&&row.paid_paise===0&&<button type="button" className={button+' text-err'} onClick={()=>inline?onOpen?.('void'):setMode('void')}>Cancel Bill</button>}
      </div>}
      {mode!=='review'&&((mode==='card'&&(!permissions.card||row.open_splits!==0||row.balance_paise<=0))||(mode==='discount'&&!permissions.discount)||(mode==='void'&&(!permissions.void||row.paid_paise!==0)))&&<p role="alert" className="text-sm text-err">This action is no longer available for this invoice.</p>}
      {mode==='card'&&permissions.card&&row.open_splits===0&&row.balance_paise>0&&<CardPaymentForm key={data.invoice.balance_paise} invoiceId={row.invoice_id} amount={Number(data.invoice.balance_paise)} onDone={()=>{onDone();onClose();}} onCancel={()=>setMode('review')}/>}
      {mode==='discount'&&permissions.discount&&<div className="space-y-2">
        <label className="block text-sm">Discount type<select className={field} value={kind} onChange={e=>setKind(e.target.value as 'percent'|'flat')}><option value="percent">Percentage</option><option value="flat">Fixed ₹</option></select></label>
        <label className="block text-sm">{kind==='percent'?'Percentage':'Amount ₹'}<input className={field} inputMode="decimal" value={value} onChange={e=>setValue(e.target.value)}/></label>
        <label className="block text-sm">Required reason<input className={field} value={reason} onChange={e=>setReason(e.target.value)} maxLength={250}/></label>
        <div className="flex gap-2"><button type="button" className={primary} disabled={busy||amount===null||amount<=0||(kind==='percent'&&amount>10000)||reason.trim().length<3} onClick={()=>void mutate(async()=>{const r=await applyBillDiscount(client,row.invoice_id,kind,amount!,reason);return r.applied?'Discount applied.':'Discount sent for approval; the bill was not changed.';})}>Apply</button><button type="button" className={button} onClick={()=>setMode('review')}>Cancel</button></div>
      </div>}
      {mode==='void'&&permissions.void&&row.paid_paise===0&&<div className="space-y-2"><p className="text-sm text-err">Void this unpaid invoice? The authorization and reason are recorded. Paid bills must use the correction/refund workflow.</p><label className="block text-sm">Required reason<input className={field} value={reason} maxLength={250} onChange={e=>setReason(e.target.value)}/></label><div className="flex gap-2"><button type="button" disabled={busy||reason.trim().length<3} className={primary} onClick={()=>void mutate(async()=>{await voidInvoice(client,row.invoice_id,reason);onClose();return 'Invoice voided.';})}>Confirm void</button><button type="button" className={button} onClick={()=>setMode('review')}>Cancel</button></div></div>}
    </div>}
  </>;
  return inline ? <div className="cashier-inline-invoice">{content}</div> : <Sheet title={`Bill ${row.invoice_number}`} onClose={()=>{if(!busy)onClose();}}>{content}</Sheet>;
}
