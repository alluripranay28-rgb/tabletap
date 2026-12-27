type PrinterKind='kitchen'|'billing';
export type PrinterProfile={transport:'bluetooth'|'wifi';address:string;width:384|576};
type PrinterPlugin={paired():Promise<{devices:{name:string;address:string}[]}>;print(options:PrinterProfile&{text:string}):Promise<{sent:boolean}>};
export function nativePrinter():PrinterPlugin|undefined {
 const cap=(window as unknown as {Capacitor?:{getPlatform?:()=>string;Plugins?:{TableTapPrinter?:PrinterPlugin}}}).Capacitor;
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
// Keep the original browser popup/PDF route on desktop and on unconfigured devices.
export function openPrintDocument(kind:PrinterKind,title:string) {
 const profile=nativePrinter()?readPrinter(kind):null;
 if(profile){const doc=document.implementation.createHTMLDocument(title);return {doc,finish:async()=>{
   const text=Array.from(doc.body.children).map(el=>el.tagName==='HR'?'--------------------------------':el.textContent??'').join('\n');
   await sendThermal(profile,text);
 }};}
 const popup=window.open('','_blank','width=480,height=700');
 if(!popup)throw new Error('Allow pop-ups or configure an Android thermal printer.');
 popup.opener=null;const doc=popup.document;doc.title=title;
 return {doc,finish:async()=>{popup.focus();popup.print();}};
}
