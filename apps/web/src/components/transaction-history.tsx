'use client';

import { useEffect,useRef,useState } from 'react';
import { formatPaise } from '@tabletap/shared';
import { Card,EmptyState,Money,Pill } from '@/components/ui';
import { AndroidPrinterSetup } from '@/components/android-printer-setup';
import { nativePrinter,readPrinter,sendThermal,openBrowserPrintDocument } from '@/lib/native-printer';
import { receiptDate,downloadReceiptPdf } from '@/lib/receipt-pdf';
import { HISTORY_PAGE_SIZE,paymentLabel,type TransactionRow } from '@/lib/transaction-history';
import type { ReceiptData } from '@/app/r/[token]/receipt';

const button='min-h-11 rounded-lg border border-ink-300 px-3 py-2 text-sm font-medium disabled:opacity-40';
const field='w-full min-w-0 rounded-lg border border-ink-300 surface px-3 py-2 text-sm';
type Filters={branch:string;from:string;to:string;field:string;search:string;method:string};
type HistoryData={rows:TransactionRow[];hasMore:boolean;branches:{id:string;name:string}[];fixedBranch:string|null};
const blank=(branch:string):Filters=>({branch,from:'',to:'',field:'bill',search:'',method:''});
function localStamp(value:string){
  return new Date(value).toLocaleString('en-IN',{day:'2-digit',month:'short',year:'numeric',hour:'2-digit',minute:'2-digit'});
}

export function TransactionHistory({initialBranch='',refreshKey=0}:{initialBranch?:string;refreshKey?:number}){
  const [draft,setDraft]=useState(()=>blank(initialBranch));
  const [applied,setApplied]=useState(()=>blank(initialBranch));
  const [page,setPage]=useState(0);
  const [revision,setRevision]=useState(0);
  const [result,setResult]=useState<{key:string;data?:HistoryData;error?:string}|null>(null);
  const [filterError,setFilterError]=useState('');
  const [printNote,setPrintNote]=useState('');
  const [printing,setPrinting]=useState(false);
  const [android,setAndroid]=useState(false);
  const printLock=useRef(false);
  const receiptRequest=useRef<AbortController|null>(null);
  const params=new URLSearchParams({branch:applied.branch,field:applied.field,search:applied.search,method:applied.method,page:String(page)});
  if(applied.from)params.set('from',new Date(applied.from).toISOString());
  // A selected end minute includes every transaction within that minute.
  if(applied.to)params.set('to',new Date(new Date(applied.to).getTime()+60_000).toISOString());
  const query=params.toString();
  const key=query+'|'+revision+'|'+refreshKey;
  const current=result?.key===key?result:null;
  const data=current?.data;
  const branches=result?.data?.branches??[];
  const fixedBranch=result?.data?.fixedBranch;
  useEffect(()=>{let active=true;queueMicrotask(()=>{if(active)setAndroid(!!nativePrinter());});return()=>{active=false;receiptRequest.current?.abort();};},[]);
  useEffect(()=>{
    const controller=new AbortController();
    void (async()=>{
      try{
        const res=await fetch('/api/staff/transactions?'+query,{cache:'no-store',signal:controller.signal});
        const body=await res.json();
        if(!res.ok)throw new Error(body.error||'Could not load transactions.');
        if(!controller.signal.aborted)setResult({key,data:body as HistoryData});
      }catch(e){if(!controller.signal.aborted)setResult({key,error:e instanceof Error?e.message:'Could not load transactions.'});}
    })();
    return()=>controller.abort();
  },[query,key]);
  function update(name:keyof Filters,value:string){setDraft(d=>({...d,[name]:value}));}
  function apply(e:React.FormEvent){
    e.preventDefault();
    const from=draft.from?new Date(draft.from).getTime():null;
    const to=draft.to?new Date(draft.to).getTime():null;
    if((from!==null&&!Number.isFinite(from))||(to!==null&&!Number.isFinite(to))||(from!==null&&to!==null&&from>to)){
      setFilterError('Choose a valid date and time range.');return;
    }
    setFilterError('');setPage(0);setApplied({...draft});setRevision(v=>v+1);
  }
  async function showReceipt(id:string,thermal:boolean,trigger:HTMLElement){
    if(printLock.current)return;
    const profile=thermal?readPrinter('billing'):null;
    if(thermal&&!profile){setPrintNote('Configure the Android bill printer first.');return;}
    printLock.current=true;setPrinting(true);setPrintNote('');
    const controller=new AbortController();receiptRequest.current=controller;
    try{
      const response=await fetch('/api/staff/transactions?'+new URLSearchParams({receipt:id}),{cache:'no-store',signal:controller.signal});
      const body=await response.json();
      if(!response.ok||!body.receipt)throw new Error(body.error||'Receipt unavailable.');
      if(controller.signal.aborted)return;
      const r=body.receipt as ReceiptData;
      const sum=r.lines.reduce((n,item)=>n+Number(item.total_paise),0);
      const text=[r.restaurant_name,r.branch_address,r.gstin?'GSTIN: '+r.gstin:null,'PAYMENT RECEIPT',
        'Bill: '+(r.invoice_number??r.receipt_number),r.table_label?'Table: '+r.table_label:null,
        receiptDate(r.issued_at,r.timezone),'--------------------------------',
        ...r.lines.flatMap(l=>[l.quantity+' × '+l.description+' — '+formatPaise(l.total_paise),l.variant,l.addons]),
        '--------------------------------','Item total: '+formatPaise(sum),
        ...(sum!==Number(r.total_paise)?['Net bill adjustments: '+formatPaise(Number(r.total_paise)-sum)]:[]),
        'TOTAL PAID: '+formatPaise(r.total_paise),'Payment: '+r.payment_methods.map(paymentLabel).join(' + '),'PAID · Restaurant confirmed',
        r.thank_you_message||'Thank you! Visit again.'].filter(Boolean).join('\n');
      if(thermal&&profile){await sendThermal(profile,text);setPrintNote('Receipt sent. Check the printed paper.');}
      else{
        const {doc,finish}=openBrowserPrintDocument('Receipt '+(r.invoice_number??r.receipt_number),()=>downloadReceiptPdf(r),trigger);
        const pre=doc.createElement('pre');pre.style.cssText='font:14px monospace;white-space:pre-wrap;overflow-wrap:anywhere;max-width:76mm;margin:16px auto;color:#000';pre.textContent=text;doc.body.append(pre);
        await finish();
      }
    }catch(e){if(!controller.signal.aborted)setPrintNote(e instanceof Error?e.message:'Receipt print failed.');}
    finally{printLock.current=false;if(!controller.signal.aborted)setPrinting(false);}
  }
  return <Card title="Transaction history" action={<Pill tone="neutral">Paid receipts</Pill>}>
    <AndroidPrinterSetup kind="billing"/>
    <form onSubmit={apply} className="space-y-3">
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <label className="min-w-0 space-y-1 text-sm font-medium">From date &amp; time<input className={field} type="datetime-local" value={draft.from} onChange={e=>update('from',e.target.value)}/></label>
        <label className="min-w-0 space-y-1 text-sm font-medium">To date &amp; time<input className={field} type="datetime-local" value={draft.to} onChange={e=>update('to',e.target.value)}/></label>
        <label className="min-w-0 space-y-1 text-sm font-medium">Branch<select className={field} value={fixedBranch||draft.branch} disabled={!!fixedBranch} onChange={e=>update('branch',e.target.value)}><option value="">All accessible branches</option>{branches.map(b=><option key={b.id} value={b.id}>{b.name}</option>)}</select></label>
        <label className="min-w-0 space-y-1 text-sm font-medium">Payment mode<select className={field} value={draft.method} onChange={e=>update('method',e.target.value)}><option value="">All payment modes</option>{['cash','upi','card','external'].map(m=><option key={m} value={m}>{paymentLabel(m)}</option>)}</select></label>
      </div>
      <p className="text-xs text-ink-500">Date and time filters use your device’s local time. Leave either date blank for an open range.</p>
      <div className="flex flex-wrap items-end gap-2">
        <label className="min-w-28 space-y-1 text-sm font-medium">Search by<select className={field} value={draft.field} onChange={e=>update('field',e.target.value)}><option value="bill">Bill number</option><option value="table">Table number</option><option value="receipt">Receipt number</option></select></label>
        <label className="min-w-0 flex-1 space-y-1 text-sm font-medium">Search<input className={field} maxLength={80} value={draft.search} onChange={e=>update('search',e.target.value)} placeholder="Enter number"/></label>
        <button type="submit" className={button+' bg-ink-900 text-white'}>Apply filters</button>
        <button type="button" className={button} onClick={()=>{const f=blank(fixedBranch||initialBranch);setDraft(f);setApplied(f);setPage(0);setFilterError('');setRevision(v=>v+1);}}>Clear</button>
      </div>
      {filterError&&<p role="alert" className="text-sm text-err">{filterError}</p>}
    </form>
    {printNote&&<p role="status" className="mt-3 text-sm">{printNote}</p>}
    <div className="mt-4" aria-busy={!current}>
      {!current?<p role="status" className="py-4 text-sm text-ink-600">Loading transactions…</p>:current.error?<p role="alert" className="text-sm text-err">{current.error}</p>:!data?.rows.length?<EmptyState title="No matching paid receipts"/>:
        <ul className="divide-y divide-ink-100">{data.rows.map(r=><li key={r.id} className="grid gap-3 py-3 sm:grid-cols-[1fr_auto] sm:items-center">
          <dl className="grid min-w-0 grid-cols-2 gap-x-3 gap-y-2 sm:grid-cols-3 lg:grid-cols-5">
            <div className="min-w-0"><dt className="text-xs text-ink-500">Bill number</dt><dd className="break-words font-semibold">{r.invoices.invoice_number}</dd><dd className="break-words text-xs text-ink-500">{r.receipt_number}</dd></div>
            <div className="min-w-0"><dt className="text-xs text-ink-500">Table number</dt><dd className="break-words text-sm">{r.invoices.table_label_snapshot}</dd><dd className="break-words text-xs text-ink-500">{r.branches?.name}</dd></div>
            <div><dt className="text-xs text-ink-500">Payment mode</dt><dd className="break-words text-sm">{r.payment_methods.map(paymentLabel).join(' + ')||'—'}</dd></div>
            <div><dt className="text-xs text-ink-500">Date &amp; time</dt><dd className="text-sm">{localStamp(r.issued_at)}</dd></div>
            <div><dt className="text-xs text-ink-500">Total paid</dt><dd><Money paise={r.total_paise}/></dd></div>
          </dl>
          <div className="flex flex-wrap gap-2"><button type="button" className={button} disabled={printing} onClick={e=>void showReceipt(r.id,false,e.currentTarget)}>View / Print receipt</button>
          {android&&<button type="button" className={button} disabled={printing} onClick={e=>void showReceipt(r.id,true,e.currentTarget)}>Thermal receipt</button>}</div>
        </li>)}</ul>}
      <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
        <button type="button" className={button} disabled={!current||page===0} onClick={()=>setPage(p=>p-1)}>Previous</button>
        <span className="text-xs text-ink-600">Page {page+1}{data?.rows.length?' · '+(page*HISTORY_PAGE_SIZE+1)+'–'+(page*HISTORY_PAGE_SIZE+data.rows.length):''}</span>
        <button type="button" className={button} disabled={!data?.hasMore||page>=2000} onClick={()=>setPage(p=>p+1)}>Next</button>
        <button type="button" className={button} onClick={()=>setRevision(v=>v+1)}>Refresh</button>
      </div>
    </div>
  </Card>;
}
