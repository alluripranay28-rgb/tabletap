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
 const popup=window.open('','_blank','width=480,height=700');
 if(!popup)throw new Error('Allow pop-ups or configure an Android thermal printer.');
 const doc=popup.document;
 // Some embedded browsers return the current page for a new-window request.
 // Never hand a live staff dashboard document to a receipt renderer.
 if(popup===window||doc===document)throw new Error('This device cannot open a separate print window. Use the configured Android printer or a browser.');
 popup.opener=null;doc.title=title;
 return {doc,finish:async()=>{popup.focus();popup.print();}};
}
