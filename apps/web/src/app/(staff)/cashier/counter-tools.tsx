'use client';

import { useEffect, useRef, useState } from 'react';
import { TransactionHistory } from '@/components/transaction-history';
import { createClient } from '@/lib/supabase/client';
import { completeTableCleaning, issueInvoice, mergeSessions, transferTable } from '@/lib/rpc';
import { Card, EmptyState, Money, Pill } from '@/components/ui';
import type { BillPermissions } from './bill-actions';

type Floor = { table_id:string; branch_id:string; label:string; state:string; session_id:string|null; session_status:string|null; session_group_id:string|null; running_total_paise:number; items_total:number; items_outstanding:number; cleaning_task_id:string|null; cleaning_status:string|null };
const button='rounded-lg border border-ink-300 px-3 py-2 text-sm font-medium disabled:opacity-40';
const input='w-full rounded-lg border border-ink-300 px-3 py-2 text-sm';

export function CounterTools({mode,branchId,permissions,refreshKey,onDone}:{
  mode:'floor'|'history';branchId:string;permissions:BillPermissions;refreshKey:number;onDone:()=>void;
}){
  return mode==='history'?<TransactionHistory key={branchId} initialBranch={branchId} refreshKey={refreshKey}/>:<FloorTools branchId={branchId} permissions={permissions} refreshKey={refreshKey} onDone={onDone}/>;
}

function FloorTools({branchId,permissions,refreshKey,onDone}:{branchId:string;permissions:BillPermissions;refreshKey:number;onDone:()=>void}){
  const [client]=useState(createClient);
  const [floor,setFloor]=useState<Floor[]>([]);
  const [floorError,setFloorError]=useState('');
  const [actionError,setActionError]=useState('');
  const [notice,setNotice]=useState('');
  const [busy,setBusy]=useState(false);
  const [source,setSource]=useState('');
  const [dest,setDest]=useState('');
  const [reason,setReason]=useState('');
  const [selected,setSelected]=useState<string[]>([]);
  const lock=useRef(false);
  useEffect(()=>{
    let active=true;
    void (async()=>{
      let q=client.from('v_floor_plan').select('table_id,branch_id,label,state,session_id,session_status,session_group_id,running_total_paise,items_total,items_outstanding,cleaning_task_id,cleaning_status').order('label');
      if(branchId)q=q.eq('branch_id',branchId);
      const r=await q;if(!active)return;
      setFloorError(r.error?.message??'');if(r.data)setFloor(r.data as Floor[]);
    })();
    return()=>{active=false;};
  },[client,branchId,refreshKey]);
  async function run(fn:()=>Promise<unknown>,success:string){
    if(lock.current)return;lock.current=true;setBusy(true);setActionError('');setNotice('');
    try{await fn();setNotice(success);setSource('');setDest('');setReason('');setSelected([]);onDone();}
    catch(e){setActionError(e instanceof Error?e.message:'Unable to confirm action; check the table before retrying.');}
    finally{lock.current=false;setBusy(false);}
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
