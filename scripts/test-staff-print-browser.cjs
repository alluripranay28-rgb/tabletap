// Real modal/iframe interaction, synthetic data only. Native OS print is stubbed.
const fs=require('node:fs'),path=require('node:path'),http=require('node:http'),assert=require('node:assert/strict');
const {chromium}=require('playwright');
const ts=require('typescript');
const source=fs.readFileSync(path.join(__dirname,'../apps/web/src/lib/native-printer.ts'),'utf8');
const bundle=ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}}).outputText;
const cssDir=path.join(__dirname,'../apps/web/.next/static/chunks');
const css=fs.readdirSync(cssDir).filter(f=>f.endsWith('.css')).map(f=>fs.readFileSync(path.join(cssDir,f),'utf8')).join('\n');
const html=`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<style>${css}</style>
<title>Staff dashboard</title><main><h1>Staff dashboard</h1><button id="kot">KOT</button><button id="bill">Bill</button><button id="qr">QR sheet</button><button id="receipt">Receipt</button></main>
<script type="module">
import {openPrintDocument,openBrowserPrintDocument} from '/print.js';
window.open=()=>{throw Error('Unexpected new window')};
window.print=()=>{throw Error('Dashboard must never print')};
window.pdfCount=0;
for(const id of ['kot','bill','qr','receipt']) document.getElementById(id).onclick=async()=>{
 const {doc,finish}=id==='qr'||id==='receipt'?openBrowserPrintDocument(id,id==='receipt'?()=>window.pdfCount++:undefined):openPrintDocument(id==='kot'?'kitchen':'billing',id);
 const p=doc.createElement('p');p.textContent='Print data '+id+' <script>unsafe</'+'script>';doc.body.append(p);
 await finish();
};
</script>`;
const server=http.createServer((req,res)=>{res.setHeader('X-Frame-Options','DENY');if(req.url==='/print.js'){res.setHeader('Content-Type','text/javascript');return res.end(bundle);}res.setHeader('Content-Type','text/html');res.end(html);});
(async()=>{
 let browser;
 try{
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  browser=await chromium.launch({headless:true});
  for(const width of [320,390,1280]){
   const ctx=await browser.newContext({viewport:{width,height:800},isMobile:width<600,hasTouch:width<600});
   const page=await ctx.newPage(),errors=[];page.on('pageerror',e=>errors.push(e.message));
   const url='http://127.0.0.1:'+server.address().port;await page.goto(url);
   for(const id of ['kot','bill','qr','receipt']){
    await page.locator('#'+id).click();
    const dialog=page.getByRole('dialog');await dialog.waitFor();
    assert.equal(await dialog.count(),1);
    const print=dialog.getByRole('button',{name:'Print',exact:true});
    await page.waitForFunction(()=>!document.querySelector('dialog button').disabled);
    const frame=page.frameLocator('dialog iframe');
    await frame.getByText('Print data '+id+' <script>unsafe</script>',{exact:true}).waitFor();
    assert.equal(await frame.locator('script').count(),0);
    await page.evaluate(()=>{window.printCount=0;const f=document.querySelector('dialog iframe');f.contentWindow.print=()=>{window.printCount++};});
    assert.equal(await page.evaluate(()=>window.printCount),0);
    await print.click();assert.equal(await page.evaluate(()=>window.printCount),1);
    if(id==='receipt'){await dialog.getByRole('button',{name:'Download PDF'}).click();assert.equal(await page.evaluate(()=>window.pdfCount),1);}
    assert.equal(ctx.pages().length,1);assert.equal(page.url(),url+'/');assert.equal(await page.title(),'Staff dashboard');
    const box=await dialog.boundingBox();assert.ok(box.x>=0&&box.x+box.width<=width+1);
    if(id==='bill'){await dialog.getByRole('button',{name:'Close'}).focus();await page.keyboard.press('Escape');}
    else await dialog.getByRole('button',{name:'Close'}).click();
    await dialog.waitFor({state:'detached'});
    assert.equal(await page.locator(':focus').getAttribute('id'),id);
   }
   assert.deepEqual(errors,[]);await ctx.close();console.log('PASS same-tab KOT, bill, QR and receipt preview at '+width+'px');
  }
 }finally{await browser?.close();server.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
