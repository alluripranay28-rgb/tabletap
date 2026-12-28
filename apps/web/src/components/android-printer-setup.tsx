'use client';
import { useState,useEffect } from 'react';
import { nativePrinter, readPrinter,savePrinter,sendThermal,type PrinterProfile } from '@/lib/native-printer';
export function AndroidPrinterSetup({kind}:{kind:'kitchen'|'billing'}){
 const [available,setAvailable]=useState(false);
 const [open,setOpen]=useState(false);
 const [transport,setTransport]=useState<'bluetooth'|'wifi'>('bluetooth');
 const [address,setAddress]=useState('');
 const [width,setWidth]=useState<384|576>(384);
 const [devices,setDevices]=useState<{name:string;address:string}[]>([]);
 const [busy,setBusy]=useState(false);
 const [note,setNote]=useState('');
 const [saved,setSaved]=useState(false);
 useEffect(()=>{let active=true;queueMicrotask(()=>{if(!active)return;setAvailable(!!nativePrinter());const p=readPrinter(kind);if(p){setTransport(p.transport);setAddress(p.address);setWidth(p.width);setSaved(true);}});return ()=>{active=false;};},[kind]);
 if(!available)return null;
 const profile:PrinterProfile={transport,address:address.trim(),width};
 async function pair(){setBusy(true);setNote('');try{setDevices((await nativePrinter()!.paired()).devices); }catch(e){setNote(e instanceof Error?e.message:String(e));}finally{setBusy(false);}}
 async function test(){setBusy(true);setNote('');try{await sendThermal(profile,'TableTap Business\nTHERMAL PRINTER TEST\n'+kind.toUpperCase()+' · '+(width===384?'58 mm':'80 mm')+'\n'+new Date().toLocaleString()+'\n₹ 123.45\nPrinter connection test');setNote('Sent to printer. Confirm the paper printed correctly before saving.');}catch(e){setNote(e instanceof Error?e.message:String(e));}finally{setBusy(false);}}
 function save(){if(!profile.address){setNote('Select or enter a printer address.');return;}try{savePrinter(kind,profile);setSaved(true);setNote('Saved on this device.');}catch{setNote('Unable to save printer settings on this device.');}}
 return <div className="my-2 w-full min-w-0 rounded-lg border border-ink-200 p-2 text-sm">
  <button type="button" className="font-semibold" onClick={()=>setOpen(v=>!v)} aria-expanded={open}>{kind==='kitchen'?'KOT':'Bill'} Android printer {saved?'· configured':'· setup'} {open?'−':'+'}</button>
  {open&&<div className="mt-2 grid gap-2">
   <label>Connection<select className="w-full rounded border p-2" value={transport} onChange={e=>{setTransport(e.target.value as 'bluetooth'|'wifi');setAddress('');}}><option value="bluetooth">Bluetooth (paired)</option><option value="wifi">Wi-Fi / LAN (IP)</option></select></label>
   {transport==='bluetooth'?<><p className="text-xs">Pair your Classic Bluetooth ESC/POS printer in Android Settings first.</p><button type="button" className="rounded border p-2" disabled={busy} onClick={()=>void pair()}>Load paired devices</button><select aria-label="Paired printer" className="w-full rounded border p-2" value={address} onChange={e=>setAddress(e.target.value)}><option value="">Choose paired printer</option>{address&&!devices.some(d=>d.address===address)&&<option value={address}>{address}</option>}{devices.map(d=><option key={d.address} value={d.address}>{d.name||'Bluetooth device'} · {d.address}</option>)}</select></>:<label>Printer IP (port 9100)<input className="w-full rounded border p-2" placeholder="192.168.1.100" inputMode="decimal" value={address} onChange={e=>setAddress(e.target.value)}/></label>}
   <label>Paper size<select className="w-full rounded border p-2" value={width} onChange={e=>setWidth(Number(e.target.value) as 384|576)}><option value={384}>58 mm / 384 dots</option><option value={576}>80 mm / 576 dots</option></select></label>
   <div className="flex flex-wrap gap-2"><button type="button" className="rounded border p-2" disabled={busy||!address} onClick={()=>void test()}>Test print</button><button type="button" className="rounded border p-2" disabled={busy||!address} onClick={save}>Save default</button><button type="button" className="rounded border p-2" disabled={busy} onClick={()=>{try{savePrinter(kind,null);setSaved(false);setNote('Printer removed. Configure another printer before printing from the Android app.');}catch{setNote('Unable to clear settings.');}}}>Remove printer</button></div>
   {note&&<p role="status">{note}</p>}
  </div>}
 </div>;
}
