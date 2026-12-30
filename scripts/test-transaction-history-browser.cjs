// Actual React history UI with synthetic API responses; no production data.
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),http=require('node:http'),assert=require('node:assert/strict');
const webpack=require('next/dist/compiled/webpack/webpack-lib');
const {chromium}=require('playwright');
const root=path.resolve(__dirname,'..'),fixture=path.join(__dirname,'tracking-browser');
const output=fs.mkdtempSync(path.join(os.tmpdir(),'tt-history-'));
const cssDir=path.join(root,'apps/web/.next/static/chunks');
const css=fs.readdirSync(cssDir).filter(f=>f.endsWith('.css')).map(f=>fs.readFileSync(path.join(cssDir,f),'utf8')).join('\n');
const build=()=>new Promise((resolve,reject)=>webpack({mode:'production',context:root,entry:path.join(fixture,'transaction-history.tsx'),output:{path:output,filename:'bundle.js'},resolve:{extensions:['.ts','.tsx','.js'],alias:{'@':path.join(root,'apps/web/src'),'@tabletap/shared':path.join(fixture,'shared.ts')}},module:{rules:[{test:/\.tsx?$/,exclude:/node_modules/,use:path.join(fixture,'ts-loader.cjs')}]},optimization:{minimize:false},performance:{hints:false}},(error,stats)=>error||stats.hasErrors()?reject(error??new Error(stats.toString({errors:true}))):resolve()));
const row={id:'00000000-0000-4000-8000-000000000001',receipt_number:'RC-001',branch_id:'00000000-0000-4000-8000-000000000002',issued_at:'2025-06-05T10:30:23.000Z',total_paise:12500,payment_methods:['cash','upi'],invoices:{invoice_number:'BILL-001',table_label_snapshot:'8'},branches:{name:'Test branch',timezone:'Asia/Kolkata'}};
const receipt={receipt_number:row.receipt_number,invoice_number:row.invoices.invoice_number,issued_at:row.issued_at,total_paise:row.total_paise,payment_methods:row.payment_methods,restaurant_name:'Test restaurant',table_label:'8',timezone:'Asia/Kolkata',lines:[{description:'Test meal',quantity:1,total_paise:12500}]};
const requests=[];
const html='<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Staff history</title><style>'+css+'</style><div id="root"></div><script>window.open=()=>{throw Error("New window forbidden")};window.print=()=>{throw Error("Dashboard printing forbidden")};</script><script src="/bundle.js"></script>';
const server=http.createServer((req,res)=>{
  const url=new URL(req.url,'http://localhost');
  if(url.pathname==='/bundle.js'){res.setHeader('Content-Type','text/javascript');return res.end(fs.readFileSync(path.join(output,'bundle.js')));}
  if(url.pathname==='/api/staff/transactions'){
    const q=Object.fromEntries(url.searchParams);requests.push(q);res.setHeader('Content-Type','application/json');
    return res.end(JSON.stringify(q.receipt?{receipt}:{rows:q.page==='1'?[{...row,invoices:{...row.invoices,invoice_number:'BILL-002'}}]:[row],hasMore:q.page!=='1',branches:[{id:row.branch_id,name:'Test branch'}],fixedBranch:null}));
  }
  res.setHeader('Content-Type','text/html');res.end(html);
});
(async()=>{let browser;try{
  await build();await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const origin='http://127.0.0.1:'+server.address().port;
  browser=await chromium.launch({headless:true});
  for(const width of [320,390,1280]){
    const ctx=await browser.newContext({viewport:{width,height:800},isMobile:width<600,hasTouch:width<600,timezoneId:'Asia/Kolkata'});
    await ctx.route('**/*',route=>route.request().url().startsWith(origin+'/')?route.continue():route.abort());
    const page=await ctx.newPage(),errors=[];page.on('pageerror',e=>errors.push(e.message));
    await page.goto(origin);await page.getByText('BILL-001',{exact:true}).waitFor();
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+1),'history overflow '+width);
    await page.getByLabel('From date & time').fill('2025-06-05T16:00');
    await page.getByLabel('To date & time').fill('2025-06-05T16:00');
    await page.getByLabel('Payment mode').selectOption('upi');
    await page.getByLabel('Search',{exact:true}).fill('BILL-001');
    await page.getByRole('button',{name:'Apply filters'}).click();await page.getByText('BILL-001',{exact:true}).waitFor();
    assert.ok(requests.some(q=>q.from==='2025-06-05T10:30:00.000Z'&&q.to==='2025-06-05T10:31:00.000Z'&&q.method==='upi'&&q.search==='BILL-001'));
    await page.getByRole('button',{name:'Next',exact:true}).click();await page.getByText('BILL-002',{exact:true}).waitFor();
    await page.getByRole('button',{name:'Previous',exact:true}).click();await page.getByText('BILL-001',{exact:true}).waitFor();
    await page.getByRole('button',{name:'View / Print receipt'}).click();
    const dialog=page.getByRole('dialog');await dialog.waitFor();
    await page.frameLocator('dialog iframe').getByText(/Test meal/).waitFor();
    await page.waitForFunction(()=>!document.querySelector('dialog button').disabled);
    await page.evaluate(()=>{window.printCount=0;document.querySelector('dialog iframe').contentWindow.print=()=>window.printCount++;});
    await dialog.getByRole('button',{name:'Print',exact:true}).click();
    assert.equal(await page.evaluate(()=>window.printCount),1);
    assert.equal(ctx.pages().length,1);assert.equal(page.url(),origin+'/');
    const box=await dialog.boundingBox();assert.ok(box.x>=0&&box.x+box.width<=width+1);
    await dialog.getByRole('button',{name:'Close'}).click();await dialog.waitFor({state:'detached'});
    assert.deepEqual(errors,[]);await ctx.close();console.log('PASS transaction filters, pagination and same-tab staff receipt at '+width+'px');
  }
}finally{await browser?.close();server.close();fs.rmSync(output,{recursive:true,force:true});}})().catch(e=>{console.error(e);process.exitCode=1;});
