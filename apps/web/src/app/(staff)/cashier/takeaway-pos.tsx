'use client';
import { openPrintDocument } from '@/lib/native-printer';
import { AndroidPrinterSetup } from '@/components/android-printer-setup';
import { useEffect, useRef, useState } from 'react';
import { createClient } from '@/lib/supabase/client';
import { Card, Money, Pill, EmptyState } from '@/components/ui';
import { formatPaise, parseRupeesToPaise } from '@tabletap/shared';
import { UpiQr } from './qr';

type Line={item_id:string;name:string;variant:string|null;addons:string[];quantity:number;unit_paise:number;total_paise:number;tax_paise:number;instructions?:string};
type Ticket={id:string;ticket_number:string;status:string;items:Line[];restaurant_name:string;address:string|null;gstin:string|null;gross_paise:number;tax_paise:number;total_paise:number;paid_at:string|null;payment_method:string|null;created_at:string;rejection_reason:string|null;upi_vpa:string|null;upi_payee:string|null};
type Item={id:string;name:string;category_id:string;base_price_paise:number;branch_id:string|null};
type Variant={id:string;item_id:string;name:string;price_paise:number;is_default:boolean};
type Addon={id:string;group_id:string;name:string;price_paise:number};
type Group={id:string;name:string;min_select:number;max_select:number|null};
type Mapping={item_id:string;group_id:string;is_required:boolean};
type Draft={item_id:string;name:string;variant_id:string|null;variant:string|null;addon_ids:string[];quantity:number;instructions:string;unit:number};
type TicketMode='cashier'|'kitchen';
const button='rounded-lg border border-ink-300 px-3 py-2 text-sm font-semibold disabled:opacity-40';
const primary='rounded-lg bg-[var(--action)] px-3 py-2 text-sm font-semibold text-[var(--on-action)] disabled:opacity-40';
const field='w-full rounded-lg border border-ink-300 px-3 py-2 text-sm';

async function printTicket(ticket:Ticket,kot=false){
 const {doc,finish}=openPrintDocument(kot?'kitchen':'billing',ticket.ticket_number);
 const style=doc.createElement('style');style.textContent='@page{margin:5mm}body{font:13px monospace;max-width:320px;margin:20px auto;color:#000}h2{text-align:center}p{margin:6px 0}hr{border:0;border-top:1px dashed #333}';doc.head.append(style);
 const line=(value:string,heading=false)=>{const p=doc.createElement(heading?'h2':'p');p.textContent=value;doc.body.append(p);};
 line(ticket.restaurant_name,true);if(ticket.address)line(ticket.address);if(ticket.gstin)line('GSTIN: '+ticket.gstin);
 line(kot?'TAKEAWAY KOT':ticket.paid_at?'TAKEAWAY PAYMENT RECEIPT':'TAKEAWAY ORDER — UNPAID',true);line(ticket.ticket_number);line(new Date(ticket.created_at).toLocaleString());
 doc.body.append(doc.createElement('hr'));
 for(const item of ticket.items){line(item.quantity+' × '+item.name+(item.variant?' / '+item.variant:'')+(kot?'':' — '+formatPaise(item.total_paise)));if(item.addons.length)line(item.addons.join(', '));if(item.instructions)line(item.instructions);}
 if(!kot){doc.body.append(doc.createElement('hr'));line('Included tax / tax charged: '+formatPaise(ticket.tax_paise));line('TOTAL: '+formatPaise(ticket.total_paise),true);line(ticket.paid_at?'PAID · '+ticket.payment_method?.toUpperCase():'NOT PAID');if(ticket.paid_at)line(new Date(ticket.paid_at).toLocaleString());}
 await finish();
}

export function TakeawayTickets({mode,branchId,refreshKey,onDone,onActiveCount,visible=true}:{mode:TicketMode;branchId:string;refreshKey:number;onDone:()=>void;onActiveCount?:(count:number|null)=>void;visible?:boolean}){
 const [client]=useState(createClient);const [tickets,setTickets]=useState<Ticket[]>([]);const [err,setErr]=useState('');const [busy,setBusy]=useState(false);const [history,setHistory]=useState(false);const [attempt,setAttempt]=useState(0);
 const [selected,setSelected]=useState<string|null>(null);const [method,setMethod]=useState<'upi'|'card'|'cash'>('cash');const [reference,setReference]=useState('');const [received,setReceived]=useState('');const [confirmed,setConfirmed]=useState(false);const [reject,setReject]=useState<string|null>(null);const [reason,setReason]=useState('');
 const lock=useRef(false);
 useEffect(()=>{let active=true;void(async()=>{
  if(!branchId){onActiveCount?.(null);return;}
  let q=client.from('takeaway_orders').select('id,ticket_number,status,items,restaurant_name,address,gstin,gross_paise,tax_paise,total_paise,paid_at,payment_method,created_at,rejection_reason,upi_vpa,upi_payee').eq('branch_id',branchId);
  q=history?q.in('status',['picked_up','rejected']).order('created_at',{ascending:false}).limit(50):q.in('status',['pending','preparing','ready']).order('created_at').limit(100);
  const r=await q;if(!active)return;if(r.error){setErr(r.error.message);onActiveCount?.(null);return;}setTickets((r.data??[]) as Ticket[]);if(!history)onActiveCount?.((r.data??[]).length);
 })();return()=>{active=false;};},[branchId,client,refreshKey,history,attempt,onActiveCount]);
 async function run(fn:()=>PromiseLike<{error:{message:string}|null}>){
  if(lock.current)return;lock.current=true;setBusy(true);setErr('');
  try{const r=await fn();if(r.error)throw new Error(r.error.message);setSelected(null);setReject(null);setAttempt(n=>n+1);onDone();}
  catch(e){setErr(e instanceof Error?e.message:'Could not confirm. Check ticket before retrying.');}
  finally{lock.current=false;setBusy(false);}
 }
 const transition=(id:string,status:string,why?:string)=>run(()=>client.rpc('transition_takeaway',{p_order_id:id,p_status:status,p_reason:why??null}));
 const chosen=tickets.find(t=>t.id===selected);const cash=parseRupeesToPaise(received);
 const paymentValid=!!chosen&&(method==='cash'?cash!==null&&cash>=chosen.total_paise:confirmed&&reference.trim().length>=4&&(method!=='upi'||!!chosen.upi_vpa));
 function print(t:Ticket,kot=false){void printTicket(t,kot).catch(e=>setErr(e instanceof Error?e.message:'Print failed'));}
 if(!visible)return null;
 return <Card title={mode==='kitchen'?'Takeaway kitchen tickets':'Takeaway tickets'}>
  <AndroidPrinterSetup kind="kitchen"/>{mode==='cashier'&&<AndroidPrinterSetup kind="billing"/>}
  <div className="mb-3 flex flex-wrap gap-2"><button className={button} type="button" onClick={()=>setHistory(false)} aria-pressed={!history}>Active</button>{mode==='cashier'&&<button className={button} type="button" onClick={()=>setHistory(true)} aria-pressed={history}>Recent completed</button>}<button className={button} type="button" onClick={()=>setAttempt(n=>n+1)}>Refresh</button></div>
  {err&&<p role="alert" className="mb-2 text-sm text-err">{err}</p>}
  {!tickets.length?<EmptyState title="No takeaway tickets"/>:<div className="grid gap-3 md:grid-cols-2">{tickets.map(t=><article key={t.id} className="rounded-xl border border-ink-200 p-3 space-y-2">
   <div className="flex justify-between gap-2"><strong>{t.ticket_number}</strong><Pill tone={t.status==='ready'?'success':t.status==='rejected'?'warn':'neutral'}>{t.status.replaceAll('_',' ')}</Pill></div>
   <p className="text-xs text-ink-500">{new Date(t.created_at).toLocaleTimeString()} · {t.paid_at?'Paid':'Unpaid'}</p>
   <ul className="divide-y divide-ink-100">{t.items.map((i,index)=><li key={index} className="py-1 text-sm"><strong>{i.quantity} × {i.name}</strong>{i.variant&&' · '+i.variant}{i.addons.length>0&&<p className="text-xs">{i.addons.join(', ')}</p>}{i.instructions&&<p className="text-xs text-warn">{i.instructions}</p>}</li>)}</ul>
   {mode==='cashier'&&<Money paise={t.total_paise} className="font-bold"/>}
   {t.rejection_reason&&<p className="text-xs text-err">{t.rejection_reason}</p>}
   <div className="flex flex-wrap gap-2">
    {mode==='kitchen'&&t.status==='pending'&&<button type="button" className={primary} disabled={busy} onClick={()=>void transition(t.id,'preparing')}>Accept &amp; Prepare</button>}
    {mode==='kitchen'&&t.status==='preparing'&&<button type="button" className={primary} disabled={busy} onClick={()=>void transition(t.id,'ready')}>Mark Ready</button>}
    {mode==='kitchen'&&['pending','preparing'].includes(t.status)&&!t.paid_at&&<button type="button" className={button+' text-err'} disabled={busy} onClick={()=>{setReject(t.id);setReason('');}}>Reject</button>}
    {mode==='cashier'&&t.status==='ready'&&!t.paid_at&&<button type="button" className={primary} disabled={busy} onClick={()=>{setSelected(t.id);setMethod('cash');setReference('');setReceived('');setConfirmed(false);}}>Collect Payment</button>}
    {mode==='cashier'&&t.status==='ready'&&t.paid_at&&<button type="button" className={primary} disabled={busy} onClick={()=>void transition(t.id,'picked_up')}>Mark Picked Up</button>}
    <button type="button" className={button} onClick={()=>print(t,true)}>Print KOT</button>
    {mode==='cashier'&&t.status!=='rejected'&&<button type="button" className={button} onClick={()=>print(t)}>{t.paid_at?'Receipt / PDF':'Print Order'}</button>}
   </div>
   {reject===t.id&&<div className="space-y-2"><input className={field} maxLength={250} placeholder="Reason for rejection" value={reason} onChange={e=>setReason(e.target.value)}/><button type="button" className={primary} disabled={busy||reason.trim().length<3} onClick={()=>void transition(t.id,'rejected',reason)}>Confirm rejection</button><button type="button" className={button} onClick={()=>setReject(null)}>Cancel</button></div>}
  </article>)}</div>}
  {chosen&&!chosen.paid_at&&<div className="mt-4 rounded-xl border border-ink-300 p-4 space-y-3"><strong>Payment · {chosen.ticket_number} · {formatPaise(chosen.total_paise)}</strong>
   <div className="flex gap-2">{(['cash','upi','card'] as const).map(m=><button type="button" key={m} className={method===m?primary:button} disabled={m==='upi'&&!chosen.upi_vpa||busy} onClick={()=>{setMethod(m);setConfirmed(false);setReference('');setReceived('');}}>{m.toUpperCase()}</button>)}</div>
   {method==='cash'?<><label className="block text-sm">Cash received<input className={field} inputMode="decimal" value={received} onChange={e=>setReceived(e.target.value)}/></label>{cash!==null&&cash>=chosen.total_paise&&<p>Change: {formatPaise(cash-chosen.total_paise)}</p>}</>:<>
    {method==='upi'&&chosen.upi_vpa&&<div className="flex justify-center"><UpiQr url={'upi://pay?'+new URLSearchParams({pa:chosen.upi_vpa,pn:chosen.upi_payee??chosen.restaurant_name,am:(chosen.total_paise/100).toFixed(2),cu:'INR',tr:chosen.ticket_number,tn:chosen.ticket_number}).toString()}/></div>}
    <label className="block text-sm">Bank / terminal reference<input className={field} value={reference} maxLength={80} onChange={e=>{setReference(e.target.value);setConfirmed(false);}}/></label>
    <label className="flex gap-2 text-sm"><input type="checkbox" checked={confirmed} onChange={e=>setConfirmed(e.target.checked)}/>I verified the actual credit / terminal approval for this amount.</label></>}
   <button type="button" className={primary} disabled={busy||!paymentValid} onClick={()=>void run(()=>client.rpc('pay_takeaway',{p_order_id:chosen.id,p_expected_paise:chosen.total_paise,p_method:method,p_reference:method==='cash'?null:reference,p_received_paise:method==='cash'?cash:null}))}>Confirm payment</button> <button type="button" className={button} disabled={busy} onClick={()=>setSelected(null)}>Cancel</button>
  </div>}
 </Card>;
}

export function TakeawayPos({branchId,refreshKey,onDone}:{branchId:string;refreshKey:number;onDone:()=>void}){
 const [client]=useState(createClient);const [items,setItems]=useState<Item[]>([]);const [categories,setCategories]=useState<{id:string;name:string}[]>([]);const [variants,setVariants]=useState<Variant[]>([]);const [groups,setGroups]=useState<Group[]>([]);const [addons,setAddons]=useState<Addon[]>([]);const [mapping,setMapping]=useState<Mapping[]>([]);
 const [search,setSearch]=useState('');const [category,setCategory]=useState('');const [cart,setCart]=useState<Draft[]>([]);const [pick,setPick]=useState<Item|null>(null);const [variant,setVariant]=useState('');const [extras,setExtras]=useState<string[]>([]);const [instructions,setInstructions]=useState('');const [error,setError]=useState('');const [busy,setBusy]=useState(false);const [created,setCreated]=useState<Ticket|null>(null);
 const lock=useRef(false);const request=useRef<string|null>(null);const [retrying,setRetrying]=useState(false);
 useEffect(()=>{let active=true;void(async()=>{
  if(!branchId)return;
  const [i,c,v,g,a,m]=await Promise.all([
   client.from('menu_items').select('id,name,category_id,base_price_paise,branch_id').eq('is_active',true).eq('is_available',true).or('branch_id.is.null,branch_id.eq.'+branchId).order('sort_order'),
   client.from('menu_categories').select('id,name').eq('is_active',true).eq('is_paused',false).or('branch_id.is.null,branch_id.eq.'+branchId).order('sort_order'),
   client.from('menu_item_variants').select('id,item_id,name,price_paise,is_default').eq('is_available',true),
   client.from('addon_groups').select('id,name,min_select,max_select').eq('is_active',true),
   client.from('addons').select('id,group_id,name,price_paise').eq('is_available',true),
   client.from('menu_item_addon_groups').select('item_id,group_id,is_required')
  ]);if(!active)return;
  if([i,c,v,g,a,m].some(r=>r.error)){setError('Could not load the menu. Reopen takeaway to retry.');return;}
  setItems((i.data??[]) as Item[]);setCategories((c.data??[]) as {id:string;name:string}[]);setVariants((v.data??[]) as Variant[]);setGroups((g.data??[]) as Group[]);setAddons((a.data??[]) as Addon[]);setMapping((m.data??[]) as Mapping[]);
 })();return()=>{active=false;};},[branchId,client]);
 const selectedVariants=variants.filter(v=>v.item_id===pick?.id);
 const selectedGroups=groups.filter(g=>mapping.some(m=>m.item_id===pick?.id&&m.group_id===g.id));
 const variantRow=selectedVariants.find(v=>v.id===variant);
 function add(item:Item,v:Variant|undefined,addIds:string[],note:string){
  if(request.current)return;
  const unit=Number(v?.price_paise??item.base_price_paise)+addons.filter(a=>addIds.includes(a.id)).reduce((s,a)=>s+Number(a.price_paise),0);
  setCart(old=>{const idx=old.findIndex(x=>x.item_id===item.id&&x.variant_id===(v?.id??null)&&x.instructions===note&&JSON.stringify(x.addon_ids)===JSON.stringify(addIds));if(idx>=0)return old.map((x,i)=>i===idx?{...x,quantity:Math.min(99,x.quantity+1)}:x);return [...old,{item_id:item.id,name:item.name,variant_id:v?.id??null,variant:v?.name??null,addon_ids:addIds,quantity:1,instructions:note,unit}];});setPick(null);
 }
 function choose(item:Item){const opts=variants.filter(v=>v.item_id===item.id);if(!opts.length&&!mapping.some(m=>m.item_id===item.id)){add(item,undefined,[],'');return;}setPick(item);setVariant(opts.find(v=>v.is_default)?.id??opts[0]?.id??'');setExtras([]);setInstructions('');}
 const validOptions=selectedGroups.every(g=>{const n=addons.filter(a=>a.group_id===g.id&&extras.includes(a.id)).length;const required=mapping.some(m=>m.item_id===pick?.id&&m.group_id===g.id&&m.is_required);return n>=Math.max(g.min_select,required?1:0)&&(g.max_select===null||n<=g.max_select);});
 async function submit(){
  if(!cart.length||lock.current)return;lock.current=true;setBusy(true);setError('');if(!request.current)request.current=crypto.randomUUID();setRetrying(true);
  try{const r=await client.rpc('create_takeaway_order',{p_branch_id:branchId,p_request_id:request.current,p_items:cart.map(x=>({item_id:x.item_id,variant_id:x.variant_id,addon_ids:x.addon_ids,quantity:x.quantity,instructions:x.instructions}))});
   if(r.error){if(r.error.code&&r.error.code!=='PGRST000'&&r.error.code!=='PGRST001'&&r.error.code!=='PGRST002'&&r.error.code!=='PGRST003'){request.current=null;setRetrying(false);}throw new Error(r.error.message);}
   setCreated(r.data as Ticket);setCart([]);request.current=null;setRetrying(false);onDone();
  }catch(e){setError(e instanceof Error?e.message:'Could not confirm. Retry the same cart to check its status.');}
  finally{lock.current=false;setBusy(false);}
 }
 const subtotal=cart.reduce((s,x)=>s+x.unit*x.quantity,0);
 return <div className="space-y-4"><Card title="New takeaway order">
  {error&&<p role="alert" className="mb-2 text-sm text-err">{error}</p>}
  {created&&<p role="status" className="mb-3 text-sm text-ok">Sent {created.ticket_number} to kitchen · {formatPaise(created.total_paise)} incl. applicable tax.</p>}
  <div className="staff-takeaway-grid grid gap-4 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]"><div className="space-y-2"><input className={field} value={search} onChange={e=>setSearch(e.target.value)} placeholder="Search menu"/>
   <div className="staff-category-strip flex gap-2 overflow-x-auto"><button type="button" className={!category?primary:button} onClick={()=>setCategory('')}>All</button>{categories.map(c=><button type="button" key={c.id} className={category===c.id?primary:button} onClick={()=>setCategory(c.id)}>{c.name}</button>)}</div>
   <div className="staff-menu-grid grid grid-cols-2 gap-2 sm:grid-cols-3 max-h-[420px] overflow-y-auto">{items.filter(i=>categories.some(c=>c.id===i.category_id)&&(!category||i.category_id===category)&&i.name.toLowerCase().includes(search.toLowerCase())).map(i=><button type="button" key={i.id} disabled={busy||retrying} className="rounded-xl border border-ink-200 p-3 text-left disabled:opacity-40" onClick={()=>choose(i)}><strong className="block text-sm">{i.name}</strong><span className="text-xs text-ink-500">{formatPaise(i.base_price_paise)} · +</span></button>)}</div>
   {pick&&<div className="rounded-xl border border-ink-300 p-3 space-y-2"><strong>{pick.name}</strong>{selectedVariants.length>0&&<select className={field} value={variant} onChange={e=>setVariant(e.target.value)}>{selectedVariants.map(v=><option key={v.id} value={v.id}>{v.name} · {formatPaise(v.price_paise)}</option>)}</select>}
    {selectedGroups.map(g=><fieldset key={g.id}><legend className="text-sm font-semibold">{g.name}</legend>{addons.filter(a=>a.group_id===g.id).map(a=><label key={a.id} className="flex gap-2 text-sm"><input type="checkbox" checked={extras.includes(a.id)} onChange={e=>setExtras(old=>e.target.checked?[...old,a.id]:old.filter(x=>x!==a.id))}/>{a.name} +{formatPaise(a.price_paise)}</label>)}</fieldset>)}
    <input className={field} placeholder="Cooking instructions (optional)" maxLength={250} value={instructions} onChange={e=>setInstructions(e.target.value)}/><button type="button" className={primary} disabled={!validOptions} onClick={()=>add(pick,variantRow,[...extras].sort(),instructions)}>Add item</button> <button type="button" className={button} onClick={()=>setPick(null)}>Cancel</button></div>}
  </div><div className="rounded-xl border border-ink-200 p-3 space-y-3"><strong>Parcel cart</strong>{!cart.length&&<EmptyState title="Tap a menu item to start"/>}
   {cart.map((x,i)=><div key={i} className="border-b border-ink-100 pb-2"><div className="flex justify-between text-sm"><span>{x.name}{x.variant?' · '+x.variant:''}</span><Money paise={x.unit*x.quantity}/></div><div className="flex gap-2 items-center"><button className={button} type="button" disabled={busy||retrying} onClick={()=>setCart(old=>old.map((r,j)=>j===i?{...r,quantity:r.quantity-1}:r).filter(r=>r.quantity>0))}>−</button>{x.quantity}<button className={button} type="button" disabled={busy||retrying||x.quantity===99} onClick={()=>setCart(old=>old.map((r,j)=>j===i?{...r,quantity:r.quantity+1}:r))}>+</button></div></div>)}
   <p className="flex justify-between"><strong>Menu subtotal</strong><Money paise={subtotal}/></p><p className="text-xs text-ink-500">The server calculates final tax and verifies current menu availability.</p><button type="button" className={primary+' w-full'} disabled={!cart.length||busy} onClick={()=>void submit()}>{busy?'Sending…':retrying?'Retry same order':'Send to Kitchen'}</button>
  </div></div>
 </Card><TakeawayTickets mode="cashier" branchId={branchId} refreshKey={refreshKey} onDone={onDone}/></div>;
}
