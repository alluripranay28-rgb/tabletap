'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { createClient } from '@/lib/supabase/client';
import { Card, EmptyState, Pill } from '@/components/ui';
import { useRealtimeFeed } from '@/lib/realtime';
import { useRefreshQueue } from '@/lib/use-refresh-queue';
import { canPauseTableOrdering } from '../../owner/dashboard-data';

type Table = {id:string;label:string;zone:string|null;seats:number;state:string;is_active:boolean;ordering_disabled:boolean;current_session_id:string|null};
type Form = {label:string;zone:string;seats:string;count:string};
const blank:Form={label:'',zone:'Indoor',seats:'4',count:'1'};

export function TableDirectory({branchId, restaurantId}:{branchId:string;restaurantId:string}) {
  const supabase=useMemo(() => createClient(), []);
  const router=useRouter();
  const [rows,setRows]=useState<Table[]>([]);
  const [loaded,setLoaded]=useState(false);
  const [error,setError]=useState('');
  const [note,setNote]=useState('');
  const [mode,setMode]=useState<'single'|'bulk'|'edit'|null>(null);
  const [editing,setEditing]=useState<Table|null>(null);
  const [form,setForm]=useState<Form>(blank);
  const [busy,setBusy]=useState(false);
  const read=useCallback(async()=>{
    const {data,error}=await supabase.from('restaurant_tables')
      .select('id,label,zone,seats,state,is_active,ordering_disabled,current_session_id')
      .eq('restaurant_id',restaurantId).eq('branch_id',branchId).eq('is_active',true).order('sort_order').order('label');
    if(error){setError(error.message);return;}
    setRows((data??[]) as Table[]);setLoaded(true);
  },[supabase,restaurantId,branchId]);
  const refresh=useRefreshQueue(read);
  useEffect(() => { void refresh(); }, [refresh]);
  useRealtimeFeed({scope:'branch',scopeId:branchId,snapshotOnly:true,onRecover:refresh,onEvent:()=>{void refresh();}});
  function start(next:'single'|'bulk'|'edit',t?:Table){
    setError('');setNote('');setEditing(t??null);
    setForm(t?{label:t.label,zone:t.zone??'',seats:String(t.seats),count:'1'}:{...blank});setMode(next);
  }
  const set=(k:keyof Form,value:string)=>setForm(f=>({...f,[k]:value}));
  async function save(e:React.FormEvent){
    e.preventDefault();
    if(busy||!mode)return;
    const label=form.label.trim(), zone=form.zone.trim()||null, seats=Number(form.seats);
    const count=mode==='bulk'?Number(form.count):1;
    if(!label||label.length>40||!Number.isInteger(seats)||seats<1||seats>50||!Number.isInteger(count)||count<1||count>50){
      setError('Enter a unique name or prefix, 1–50 seats and 1–50 tables.');return;
    }
    setBusy(true);setError('');setNote('');
    try{
      if(mode==='edit'&&editing){
        const {data,error}=await supabase.from('restaurant_tables').update({label,zone,seats})
          .eq('restaurant_id',restaurantId).eq('branch_id',branchId).eq('id',editing.id).eq('is_active',true)
          .select('id').maybeSingle();
        if(error||!data)throw new Error(error?.message??'Table changed or is no longer accessible.');
        setNote('Table updated. Existing QR code is unchanged.');
      } else {
        const names=Array.from({length:count},(_,n)=>mode==='bulk'?label+' '+(n+1):label);
        if(names.some(n=>n.length>50))throw new Error('Table names are too long.');
        const {error}=await supabase.from('restaurant_tables').insert(names.map(label=>({
          restaurant_id:restaurantId,branch_id:branchId,label,zone,seats,
        })));
        if(error)throw new Error(error.message);
        const qr=await supabase.rpc('ensure_table_qr_codes',{p_branch_id:branchId});
        setNote(qr.error?'Tables created. QR generation failed; use Settings to generate missing QR codes.':count+' table(s) created. QR codes are available in Settings.');
      }
      setMode(null);await refresh();router.refresh();
    }catch(e){setError(e instanceof Error?e.message:'Table update failed.');}
    finally{setBusy(false);}
  }
  async function toggle(t:Table){
    if(busy)return;
    if(!canPauseTableOrdering(t)){setError('Only free tables can change ordering availability here.');return;}
    setBusy(true);setError('');setNote('');
    try{
      const {data,error}=await supabase.from('restaurant_tables').update({ordering_disabled:!t.ordering_disabled})
        .eq('restaurant_id',restaurantId).eq('branch_id',branchId).eq('id',t.id).eq('is_active',true)
        .eq('state','available').is('current_session_id',null).eq('ordering_disabled',t.ordering_disabled)
        .select('id').maybeSingle();
      if(error||!data)throw new Error(error?.message??'Table is no longer free. Refresh and try again.');
      setNote(t.ordering_disabled?'Ordering enabled.':'Ordering paused for this table.');
      await refresh();router.refresh();
    }catch(e){setError(e instanceof Error?e.message:'Could not update availability.');}
    finally{setBusy(false);}
  }
  return <Card title="Tables & QR" action={<div className="flex flex-wrap gap-2">
    <button type="button" className="owner-action" disabled={busy} onClick={()=>start('bulk')}>Bulk add tables</button>
    <button type="button" className="owner-action owner-action-primary" disabled={busy} onClick={()=>start('single')}>+ Add table</button>
  </div>}>
    <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
      <p className="text-sm text-ink-600">{loaded?rows.length+' active tables':'Loading tables…'} · Table limits are enforced by the restaurant subscription.</p>
      <div className="flex flex-wrap gap-2"><Link className="owner-action" href="/settings">Manage / print QR codes</Link><button type="button" className="owner-action" onClick={()=>void refresh()}>Refresh</button></div>
    </div>
    <p className="text-sm text-ink-600 mb-3">Assign waiters to occupied tables on the live floor. Permanent archival is not enabled until its database concurrency guard is verified.</p>
    {error&&<p role="alert" className="text-sm text-err mb-3">{error}</p>}
    {note&&<p role="status" className="text-sm text-ok mb-3">{note}</p>}
    {mode&&<form onSubmit={save} className="rounded-xl border border-ink-200 p-4 mb-4 space-y-3">
      <h3 className="font-semibold">{mode==='bulk'?'Bulk add tables':mode==='edit'?'Edit table':'Add table'}</h3>
      <div className="grid sm:grid-cols-2 gap-3">
        <label className="flex flex-col gap-1 text-sm">{mode==='bulk'?'Table name prefix (e.g. Patio)':'Table name'}<input required maxLength={40} className="rounded-md border border-ink-300 p-2 surface" value={form.label} onChange={e=>set('label',e.target.value)}/></label>
        <label className="flex flex-col gap-1 text-sm">Section<input maxLength={40} className="rounded-md border border-ink-300 p-2 surface" value={form.zone} onChange={e=>set('zone',e.target.value)}/></label>
        <label className="flex flex-col gap-1 text-sm">Seats<input required type="number" min={1} max={50} className="rounded-md border border-ink-300 p-2 surface" value={form.seats} onChange={e=>set('seats',e.target.value)}/></label>
        {mode==='bulk'&&<label className="flex flex-col gap-1 text-sm">Number of tables<input required type="number" min={1} max={50} className="rounded-md border border-ink-300 p-2 surface" value={form.count} onChange={e=>set('count',e.target.value)}/></label>}
      </div>
      <div className="flex gap-2"><button type="submit" disabled={busy} className="owner-action owner-action-primary">Save changes</button><button type="button" disabled={busy} className="owner-action" onClick={()=>setMode(null)}>Cancel</button></div>
    </form>}
    {loaded&&rows.length===0?<EmptyState title="No active tables" />:<div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
      {rows.map(t=><div key={t.id} className="rounded-xl border border-ink-200 p-4">
        <Pill tone={t.state==='available'&&!t.ordering_disabled?'success':t.current_session_id?'warn':'neutral'}>{t.ordering_disabled?'Ordering paused':t.state.replaceAll('_',' ')}</Pill>
        <h3 className="text-lg font-semibold mt-2">{t.label}</h3>
        <p className="text-sm text-ink-600">{t.seats} seats · {t.zone||'No section'}</p>
        <div className="flex flex-wrap gap-2 mt-3">
          <button type="button" disabled={busy} className="owner-action" onClick={()=>start('edit',t)}>Edit</button>
          <button type="button" disabled={busy||!canPauseTableOrdering(t)} className="owner-action" onClick={()=>void toggle(t)}>{t.ordering_disabled?'Enable':'Disable'}</button>
          <Link className="owner-action" href="/settings">QR</Link>
        </div>
      </div>)}
    </div>}
  </Card>;
}
