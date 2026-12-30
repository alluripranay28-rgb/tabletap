'use client';

import { useEffect, useRef, useState } from 'react';
import { nativePrinter,readPrinter,sendThermal,openBrowserPrintDocument } from '@/lib/native-printer';
import { AndroidPrinterSetup } from '@/components/android-printer-setup';
import { formatPaise } from '@tabletap/shared';
import { receiptDate,downloadReceiptPdf } from '@/lib/receipt-pdf';
import type { ReceiptData } from '@/app/r/[token]/receipt';
import { createClient } from '@/lib/supabase/client';
import { completeTableCleaning, issueInvoice, mergeSessions, transferTable } from '@/lib/rpc';
import { Card, EmptyState, Money, Pill } from '@/components/ui';
import type { BillPermissions } from './bill-actions';

type Floor = { table_id:string; branch_id:string; label:string; state:string; session_id:string|null; session_status:string|null; session_group_id:string|null; running_total_paise:number; items_total:number; items_outstanding:number; cleaning_task_id:string|null; cleaning_status:string|null };
type Receipt = {id:string;public_token:string;receipt_number:string;issued_at:string;total_paise:number;payment_methods:string[];expires_at:string|null;invoices:{invoice_number:string;table_label_snapshot:string;status:string;balance_paise:number}};
const button='rounded-lg border border-ink-300 px-3 py-2 text-sm font-medium disabled:opacity-40';
const input='w-full rounded-lg border border-ink-300 px-3 py-2 text-sm';

export function CounterTools({mode,branchId,permissions,refreshKey,onDone}:{
  mode:'floor'|'history';branchId:string;permissions:BillPermissions;refreshKey:number;onDone:()=>void;
}){
  const [client]=useState(createClient);
  const [floor,setFloor]=useState<Floor[]>([]);
  const [receipts,setReceipts]=useState<Receipt[]>([]);
  const [receiptError,setReceiptError]=useState('');
  const [android,setAndroid]=useState(false);
  const [printing,setPrinting]=useState(false);
  const [printNote,setPrintNote]=useState('');
  const printLock=useRef(false);
  useEffect(()=>{let active=true;queueMicrotask(()=>{if(active)setAndroid(!!nativePrinter());});return ()=>{active=false;};},[]);
  async function printReceipt(token:string,thermal=false,trigger?:HTMLElement){
    if(printLock.current)return;
    const profile=thermal?readPrinter('billing'):null;
    if(thermal&&!profile){setPrintNote('Configure the Android bill printer first.');return;}
    printLock.current=true;setPrinting(true);setPrintNote('');
    try{
      const {data,error}=await client.rpc('receipt_by_token',{p_token:token});
      if(error||!data)throw new Error('Receipt unavailable or expired.');
      const r=data as ReceiptData;
      const sum=r.lines.reduce((n,item)=>n+Number(item.total_paise),0);
      const text=[r.restaurant_name,r.branch_address,r.gstin?'GSTIN: '+r.gstin:null,'PAYMENT RECEIPT',
        'Bill: '+(r.invoice_number??r.receipt_number),r.table_label?'Table: '+r.table_label:null,
        receiptDate(r.issued_at,r.timezone),'--------------------------------',
        ...r.lines.flatMap(l=>[l.quantity+' × '+l.description+' — '+formatPaise(l.total_paise),l.variant,l.addons]),
        '--------------------------------','Item total: '+formatPaise(sum),
        ...(sum!==Number(r.total_paise)?['Net bill adjustments: '+formatPaise(Number(r.total_paise)-sum)]:[]),
        'TOTAL PAID: '+formatPaise(r.total_paise),'Payment: '+r.payment_methods.join(' + '),'PAID · Restaurant confirmed',
        r.thank_you_message||'Thank you! Visit again.'].filter(Boolean).join('\n');
      if(thermal&&profile){await sendThermal(profile,text);setPrintNote('Receipt sent. Check the printed paper.');}
      else{
        const {doc,finish}=openBrowserPrintDocument('Receipt '+(r.invoice_number??r.receipt_number),()=>downloadReceiptPdf(r),trigger);
        const pre=doc.createElement('pre');pre.style.cssText='font:14px monospace;white-space:pre-wrap;overflow-wrap:anywhere;max-width:76mm;margin:16px auto;color:#000';pre.textContent=text;doc.body.append(pre);
        await finish();
      }
    }catch(e){setPrintNote(e instanceof Error?e.message:'Receipt print failed');}
    finally{printLock.current=false;setPrinting(false);}
  }
  const [floorError,setFloorError]=useState('');
  const [actionError,setActionError]=useState('');
  const [notice,setNotice]=useState('');
  const [busy,setBusy]=useState(false);
  const [source,setSource]=useState('');
  const [dest,setDest]=useState('');
  const [reason,setReason]=useState('');
  const [selected,setSelected]=useState<string[]>([]);
  const [search,setSearch]=useState('');
  const lock=useRef(false);
  useEffect(()=>{
    let active=true;
    void (async()=>{
      if(mode==='floor'){
        let q=client.from('v_floor_plan').select('table_id,branch_id,label,state,session_id,session_status,session_group_id,running_total_paise,items_total,items_outstanding,cleaning_task_id,cleaning_status').order('label');
        if(branchId)q=q.eq('branch_id',branchId);
        const r=await q;if(!active)return;
        setFloorError(r.error?.message??'');if(r.data)setFloor(r.data as Floor[]);
      }else{
        let q=client.from('receipts').select('id,public_token,receipt_number,issued_at,total_paise,payment_methods,expires_at,invoices!receipts_invoice_id_fkey!inner(invoice_number,table_label_snapshot,status,balance_paise)').eq('invoices.status','paid').eq('invoices.balance_paise',0).order('issued_at',{ascending:false}).limit(50);
        if(branchId)q=q.eq('branch_id',branchId);
        const r=await q;if(!active)return;
        setReceiptError(r.error?.message??'');if(r.data)setReceipts(r.data as unknown as Receipt[]);
      }
    })();
    return()=>{active=false;};
  },[client,mode,branchId,refreshKey]);
  async function run(fn:()=>Promise<unknown>,success:string){
    if(lock.current)return;lock.current=true;setBusy(true);setActionError('');setNotice('');
    try{await fn();setNotice(success);setSource('');setDest('');setReason('');setSelected([]);onDone();}
    catch(e){setActionError(e instanceof Error?e.message:'Unable to confirm action; check the table before retrying.');}
    finally{lock.current=false;setBusy(false);}
  }
  if(mode==='history'){
    const term=search.trim().toLowerCase();
    const filtered=receipts.filter(r=>[r.receipt_number,r.invoices?.invoice_number,r.invoices?.table_label_snapshot,...r.payment_methods].some(s=>s?.toLowerCase().includes(term)));
    return <Card title="Transaction history" action={<Pill tone="neutral">Latest 50 paid receipts</Pill>}>
      <AndroidPrinterSetup kind="billing"/>
      {printNote&&<p role="status" className="mb-2 text-sm">{printNote}</p>}
      <input className={input} value={search} onChange={e=>setSearch(e.target.value)} placeholder="Find receipt, invoice, table or payment method" aria-label="Search receipts"/>
      {receiptError?<p role="alert" className="mt-2 text-err">{receiptError}</p>:!filtered.length?<EmptyState title="No matching paid receipts"/>:<ul className="divide-y divide-ink-100">{filtered.map(r=><li key={r.id} className="flex flex-wrap items-center gap-3 py-3">
        <div className="min-w-0 flex-1"><p className="font-semibold">{r.invoices?.invoice_number??r.receipt_number} · {r.invoices?.table_label_snapshot}</p><p className="text-xs text-ink-500">{new Date(r.issued_at).toLocaleString()} · {r.payment_methods.join(', ')}</p></div>
        <Money paise={r.total_paise}/><Pill tone="success">Paid</Pill>
        {(!r.expires_at||new Date(r.expires_at)>new Date())&&<button type="button" className={button} disabled={printing} onClick={e=>void printReceipt(r.public_token,false,e.currentTarget)}>View / Reprint Receipt</button>}
        {android&&(!r.expires_at||new Date(r.expires_at)>new Date())&&<button type="button" className={button} disabled={printing} onClick={()=>void printReceipt(r.public_token,true)}>Thermal receipt</button>}
      </li>)}</ul>}
    </Card>;
  }
  const live=floor.filter(r=>r.session_id&&['open','billing'].includes(r.session_status??''));
  const src=live.find(r=>r.session_id===source);
  const targets=floor.filter(r=>r.branch_id===src?.branch_id&&r.state==='available'&&!r.session_id);
  const picked=live.filter(r=>selected.includes(r.session_id??''));
  const mergeable=picked.length>=2&&picked.every(r=>r.branch_id===picked[0]?.branch_id&&!r.session_group_id);
  return <div className="space-y-4">
    <Card title="Active tables">
      {floorError&&<p role="alert" className="text-err">{floorError}</p>}
      {actionError&&<p role="alert" className="text-err">{actionError}</p>}
      {notice&&<p role="status" className="text-ok">{notice}</p>}
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">{floor.filter(r=>r.session_id||r.cleaning_task_id).map(r=><div key={r.table_id} className="space-y-2 rounded-xl border border-ink-200 p-3">
        <div className="flex items-center justify-between"><strong>Table {r.label}</strong><Pill tone={r.state==='cleaning_required'?'warn':'neutral'}>{r.state.replaceAll('_',' ')}</Pill></div>
        <Money paise={r.running_total_paise}/><p className="text-xs text-ink-500">{r.items_total} items · {r.items_outstanding} outstanding</p>
        <div className="flex flex-wrap gap-2">
          {r.session_id&&['open','billing'].includes(r.session_status??'')&&<button type="button" className={button} disabled={busy||r.items_outstanding>0||Number(r.items_total)===0} onClick={()=>void run(()=>issueInvoice(client,r.session_id!),'Invoice available in Open bills.')}>Generate Bill</button>}
          {r.cleaning_task_id&&r.state==='cleaning_required'&&<button type="button" className={button} disabled={busy} onClick={()=>void run(()=>completeTableCleaning(client,r.cleaning_task_id!),'Cleaning completed; table released if settled.')}>Confirm cleaned / Close Table</button>}
          {permissions.transfer&&r.session_id&&live.some(t=>t.session_id===r.session_id)&&<button type="button" className={button} onClick={()=>{setSource(r.session_id!);setDest('');setReason('');}}>Transfer Table</button>}
          {permissions.merge&&r.session_id&&!r.session_group_id&&live.some(t=>t.session_id===r.session_id)&&<label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={selected.includes(r.session_id)} onChange={e=>setSelected(s=>e.target.checked?[...s,r.session_id!]:s.filter(a=>a!==r.session_id))}/>Select for merge</label>}
        </div>
      </div>)}</div>
      {!floor.some(r=>r.session_id||r.cleaning_task_id)&&<EmptyState title="No active tables"/>}
    </Card>
    {permissions.transfer&&src&&<Card title={`Transfer table ${src.label}`}>
      <div className="space-y-2"><label className="block text-sm">Available destination<select className={input} value={dest} onChange={e=>setDest(e.target.value)}><option value="">Select table</option>{targets.map(t=><option key={t.table_id} value={t.table_id}>{t.label}</option>)}</select></label>
      <label className="block text-sm">Reason<input className={input} value={reason} onChange={e=>setReason(e.target.value)}/></label>
      <div className="flex gap-2"><button type="button" className={button} disabled={busy||!targets.some(t=>t.table_id===dest)||reason.trim().length<3} onClick={()=>void run(()=>transferTable(client,source,dest,reason),'Table transferred.')}>Confirm Transfer</button><button type="button" className={button} onClick={()=>{setSource('');setDest('');setReason('');}}>Cancel</button></div></div>
    </Card>}
    {permissions.merge&&selected.length>0&&<Card title="Merge bills before invoicing"><p className="text-sm text-ink-600">Selected: {picked.map(r=>r.label).join(', ')}. Existing invoices cannot be merged; the server also checks branch and session eligibility.</p><div className="mt-2 flex gap-2"><button type="button" className={button} disabled={busy||!mergeable} onClick={()=>void run(()=>mergeSessions(client,picked.map(r=>r.session_id!), 'Combined at cashier'),'Tables merged; issue one consolidated bill.')}>Confirm Merge</button><button className={button} type="button" onClick={()=>setSelected([])}>Clear Selection</button></div></Card>}
  </div>;
}
