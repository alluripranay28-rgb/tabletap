type PrinterKind='kitchen'|'billing';
export type PrinterProfile={transport:'bluetooth'|'wifi';address:string;width:384|576};
type PrinterPlugin={paired():Promise<{devices:{name:string;address:string}[]}>;print(options:PrinterProfile&{text:string}):Promise<{sent:boolean}>};
function capacitor() {
 return typeof window==='undefined'?undefined:(window as unknown as {Capacitor?:{getPlatform?:()=>string;Plugins?:{TableTapPrinter?:PrinterPlugin}}}).Capacitor;
}
export function nativePrinter():PrinterPlugin|undefined {
 const cap=capacitor();
 return cap?.getPlatform?.()==='android'?cap.Plugins?.TableTapPrinter:undefined;
}
const key=(kind:PrinterKind)=>'tabletap-printer-v1:'+kind;
export function readPrinter(kind:PrinterKind):PrinterProfile|null {
 try {const p=JSON.parse(localStorage.getItem(key(kind))??'null');return p&&['bluetooth','wifi'].includes(p.transport)&&typeof p.address==='string'&&[384,576].includes(p.width)?p:null;}catch{return null;}
}
export function savePrinter(kind:PrinterKind,p:PrinterProfile|null){if(p)localStorage.setItem(key(kind),JSON.stringify(p));else localStorage.removeItem(key(kind));}
export async function sendThermal(profile:PrinterProfile,text:string){
 const plugin=nativePrinter();if(!plugin)throw new Error('Install the TableTap printer APK.');
 const result=await plugin.print({...profile,text});if(!result.sent)throw new Error('Print could not be sent.');
}
// Browser printing belongs in a real browser, never the Android app WebView.
export function openPrintDocument(kind:PrinterKind,title:string) {
 const android=capacitor()?.getPlatform?.()==='android';
 if(android&&!nativePrinter())throw new Error('Install the latest TableTap Business printer APK to print from Android.');
 const profile=android?readPrinter(kind):null;
 if(android&&!profile)throw new Error(kind==='kitchen'?'Configure and save your KOT printer from Kitchen → Printer before printing.':'Configure and save your bill printer before printing.');
 if(profile){const doc=document.implementation.createHTMLDocument(title);return {doc,finish:async()=>{
   const text=Array.from(doc.body.children).map(el=>el.tagName==='HR'?'--------------------------------':el.textContent??'').join('\n');
   await sendThermal(profile,text);
 }};}
 return openBrowserPrintDocument(title);
}

/** Render only the job, never the staff dashboard. No new windows or routes. */
export function openBrowserPrintDocument(title:string,downloadPdf?:()=>void,trigger?:HTMLElement){
 const doc=document.implementation.createHTMLDocument(title);
 return {doc,finish:async()=>showPrintPreview(doc,downloadPdf,trigger)};
}

function showPrintPreview(doc:Document,downloadPdf?:()=>void,initiator?:HTMLElement){
 const previous=document.querySelector<HTMLDialogElement>('dialog[data-staff-print-preview]');
 // One preview at a time, even if several asynchronous jobs finish together.
 if(previous?.open)throw new Error('Close the current print preview first.');
 const trigger=initiator??(document.activeElement instanceof HTMLElement?document.activeElement:null);
 const dialog=document.createElement('dialog');
 dialog.dataset.staffPrintPreview='';
 dialog.setAttribute('aria-label', 'Print preview: '+doc.title);
 dialog.className='m-auto w-[calc(100%_-_1rem)] max-w-2xl rounded-xl border border-ink-200 bg-white p-0 text-ink-900 shadow-xl backdrop:bg-black/50';
 const panel=document.createElement('div');
 panel.className='flex h-[min(85dvh,46rem)] min-h-0 flex-col';
 const header=document.createElement('header');
 header.className='flex flex-wrap items-center justify-between gap-2 border-b border-ink-200 px-4 py-3';
 const heading=document.createElement('h2');heading.className='min-w-0 break-words text-lg font-bold';heading.textContent=doc.title;
 const controls=document.createElement('div');controls.className='flex flex-wrap gap-2';
 const button=(label:string,primary=false)=>{
  const b=document.createElement('button');b.type='button';b.textContent=label;
  b.className='min-h-11 rounded-lg px-4 py-2 text-sm font-semibold '+(primary?'bg-ink-900 text-white disabled:opacity-40':'border border-ink-300');
  controls.append(b);return b;
 };
 const print=button('Print',true);print.disabled=true;
 const close=button('Close');close.autofocus=true;
 const frame=document.createElement('iframe');frame.title='Printable '+doc.title;
 // Local static HTML only. Allow the browser print dialog, but not scripts or navigation.
 frame.setAttribute('sandbox','allow-same-origin allow-modals');
 frame.className='min-h-0 w-full flex-1 border-0 bg-white';
 const error=document.createElement('p');error.className='px-4 py-2 text-sm text-err';error.setAttribute('role','alert');error.hidden=true;
 const report=(message:string)=>{error.textContent=message;error.hidden=false;};
 print.addEventListener('click',()=>{
  try{error.hidden=true;const target=frame.contentWindow;if(!target)throw Error();
   target.focus();target.print();print.focus({preventScroll:true});
  }catch{report('Printing is unavailable on this device. Try another browser.');}
 });
 if(downloadPdf){const pdf=button('Download PDF');pdf.addEventListener('click',()=>{
  try{error.hidden=true;downloadPdf();}catch{report('Could not download the receipt. Please try again.');}
 });}
 frame.addEventListener('load',()=>{print.disabled=false;},{once:true});
 close.addEventListener('click',()=>dialog.close());
 dialog.addEventListener('close',()=>{dialog.remove();if(trigger?.isConnected)trigger.focus({preventScroll:true});},{once:true});
 header.append(heading,controls);panel.append(header,error,frame);dialog.append(panel);
 frame.srcdoc='<!doctype html>'+doc.documentElement.outerHTML;
 document.body.append(dialog);
 try{dialog.showModal();}catch(e){dialog.remove();throw e;}
}
