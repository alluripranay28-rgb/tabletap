import assert from 'node:assert/strict';
import { openPrintDocument } from '../apps/web/src/lib/native-printer.ts';
let calls=0, sent=[]; const body={children:[{tagName:'PRE',textContent:'sample ticket'}]}; const live={title:'dashboard'}; globalThis.document=Object.assign(live,{implementation:{createHTMLDocument:title=>({title,body})}});
let storage=new Map();globalThis.localStorage={getItem:k=>storage.get(k)??null};let android={getPlatform:()=> 'android',Plugins:{TableTapPrinter:{print:async p=>{sent.push(p);return {sent:true}}}}};globalThis.window={Capacitor:android,open:()=>{calls++;throw Error('forbidden popup')}};
for(const kind of ['kitchen','billing'])assert.throws(()=>openPrintDocument(kind,'ticket'),/Configure and save/);assert.equal(calls,0);console.log('PASS android unconfigured kitchen and billing');
window.Capacitor={...android,Plugins:{}};assert.throws(()=>openPrintDocument('kitchen','ticket'),/latest TableTap/);assert.equal(calls,0);console.log('PASS Android plugin absent');
window.Capacitor=android;for(const kind of ['kitchen','billing']){storage.set('tabletap-printer-v1:'+kind,JSON.stringify({transport:'bluetooth',address:'test',width:384}));const job=openPrintDocument(kind,'ticket');assert.notEqual(job.doc,document);await job.finish();}assert.equal(sent.length,2);assert.equal(calls,0);console.log('PASS configured native kitchen and billing');
window.Capacitor=undefined;
for(const kind of ['kitchen','billing']){
 const job=openPrintDocument(kind,'invoice');
 assert.notEqual(job.doc,document);
 assert.equal(job.doc.title,'invoice');
}
assert.equal(calls,0);assert.equal(document.title,'dashboard');
console.log('PASS browser jobs use isolated documents, never window.open');
