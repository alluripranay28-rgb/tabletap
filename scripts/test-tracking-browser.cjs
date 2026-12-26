// Isolated mobile browser QA of actual React tracker with synthetic order snapshots.
// No production secrets, no outbound requests, no real order or WhatsApp traffic.
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const http=require('node:http'),assert=require('node:assert/strict');
const webpack=require('next/dist/compiled/webpack/webpack-lib');
const {chromium}=require('playwright');
const root=path.resolve(__dirname,'..'),fixture=path.join(__dirname,'tracking-browser');
const output=fs.mkdtempSync(path.join(os.tmpdir(),'tt-tracking-browser-'));
const cssDir=path.join(root,'apps/web/.next/static/chunks');
const rawModule=fs.readFileSync(path.join(root,'apps/web/src/app/t/[code]/order-tracker.module.css'),'utf8');
const css=fs.readdirSync(cssDir).filter(f=>f.endsWith('.css')).map(f=>fs.readFileSync(path.join(cssDir,f),'utf8')).join('\n')+'\n'+rawModule.replace(/\.([A-Za-z][A-Za-z0-9_-]*)/g,'.tt-test-$1');
const build=()=>new Promise((resolve,reject)=>webpack({mode:'production',context:root,entry:path.join(fixture,'fixture.tsx'),output:{path:output,filename:'bundle.js'},resolve:{extensions:['.ts','.tsx','.js'],alias:{'@/lib/supabase/client$':path.join(fixture,'receipt-supabase.ts'),'@':path.join(root,'apps/web/src'),'@tabletap/shared':path.join(fixture,'shared.ts')}},module:{rules:[{test:/\.tsx?$/,exclude:/node_modules/,use:path.join(fixture,'ts-loader.cjs')},{test:/\.module\.css$/,use:path.join(fixture,'css-loader.cjs')}]},optimization:{minimize:false},performance:{hints:false}},(error,stats)=>error||stats.hasErrors()?reject(error??new Error(stats.toString({errors:true}))):resolve()));
const html='<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>'+css+'</style></head><body><div id="root"></div><script src="/bundle.js"></script></body></html>';
const server=http.createServer((req,res)=>{if(req.url==='/bundle.js'){res.setHeader('Content-Type','text/javascript');return res.end(fs.readFileSync(path.join(output,'bundle.js')));}res.setHeader('Content-Type','text/html');res.end(html);});
const timer=page=>page.getByRole('timer').first();
const seconds=s=>s.split(':').map(Number).reduce((m,s)=>m*60+s,0);
(async()=>{
  let browser;
  try{
    await build();await new Promise((resolve,reject)=>server.listen(0,'127.0.0.1',resolve).once('error',reject));
    const origin='http://127.0.0.1:'+server.address().port;
    browser=await chromium.launch({headless:true});
    const context=await browser.newContext({viewport:{width:390,height:844},isMobile:true,hasTouch:true});
    await context.route('**/*',route=>route.request().url().startsWith(origin+'/')?route.continue():route.abort());
    const page=await context.newPage();const errors=[];page.on('pageerror',error=>errors.push(error.message));
    await page.goto(origin);await page.getByText('Your food is being prepared',{exact:true}).waitFor();
    for(const width of [320,360,390,430]){
      await page.setViewportSize({width,height:844});
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+1),'horizontal overflow at '+width);
      assert.equal(await page.locator('.tt-test-stepLabel').count(),5);
      console.log('PASS mobile viewport',width);
    }
    const stir=page.locator('.tt-test-stir').first();
    await page.waitForFunction(()=>getComputedStyle(document.querySelector('.tt-test-stir')).animationPlayState==='running');
    for(const name of ['stir','pan','steam','flame','blink']){
      const state=await page.locator('.tt-test-'+name).first().evaluate(el=>getComputedStyle(el).animationName);
      assert.notEqual(state,'none',name+' animation');
    }
    const before=await stir.evaluate(el=>getComputedStyle(el).transform);
    await page.waitForTimeout(700);assert.notEqual(await stir.evaluate(el=>getComputedStyle(el).transform),before,'stir motion');
    await page.emulateMedia({reducedMotion:'reduce'});
    assert.equal(await stir.evaluate(el=>getComputedStyle(el).animationName),'none');
    await page.emulateMedia({reducedMotion:'no-preference'});console.log('PASS animation playback and system reduced-motion setting');
    const stages=[['received','received your order'],['accepted','kitchen has accepted your order'],['preparing','Your food is being prepared'],['ready','Your food is ready!'],['served','Enjoy your meal!']];
    for(const [stage,message] of stages){
      await page.getByRole('button',{name:stage,exact:true}).click();await page.getByRole('heading',{name:new RegExp(message,'i')}).waitFor();
      assert.equal(await page.locator('.tt-test-stepLabel').count(),5);
    }
    console.log('PASS all five status messages');
    await page.getByRole('button',{name:'preparing',exact:true}).click();
    await page.getByRole('button',{name:'ETA 5m'}).click();
    await timer(page).waitFor();const start=seconds(await timer(page).innerText());
    await page.waitForFunction(start=>{const text=document.querySelector('[role=timer]')?.textContent??'';return text.split(':').map(Number).reduce((m,s)=>m*60+s,0)<start;},start,{timeout:2200});
    assert.ok(seconds(await timer(page).innerText())<start);
    await page.reload();await timer(page).waitFor();assert.ok(seconds(await timer(page).innerText())<300);
    console.log('PASS countdown tick, adjusted ETA and refresh');
    await page.getByRole('button',{name:'ETA 3s'}).click();
    await page.getByText('Almost ready! Thank you for your patience.',{exact:true}).waitFor({timeout:8000});
    assert.equal(await page.getByText('Your food is being prepared',{exact:true}).count(),1);
    console.log('PASS expiry does not change order state');
    await page.getByRole('button',{name:'ETA 5m'}).click();await page.getByRole('button',{name:'Add order'}).click();
    assert.equal(await page.getByRole('timer').count(),2);
    const kitchen=await context.newPage();await kitchen.goto(origin);
    const selector=kitchen.getByRole('combobox',{name:'Order to simulate',exact:true});
    await selector.locator('option[value="2"]').waitFor({state:'attached'});
    await selector.selectOption({value:'2'});
    await kitchen.getByRole('button',{name:'ready',exact:true}).click();
    await page.getByRole('heading',{name:'Your food is ready!',exact:true}).waitFor();
    assert.equal(await page.getByRole('timer').count(),1);
    assert.equal(await page.getByText('Your food is being prepared',{exact:true}).count(),1);
    assert.deepEqual(errors,[]);console.log('PASS independent orders and cross-tab snapshot simulation (not Supabase WebSocket)');
    const receipt=await context.newPage();receipt.on('pageerror',error=>errors.push(error.message));
    await receipt.goto(origin+'/receipt');
    const review=receipt.getByRole('link',{name:'Write a Google review'});
    await review.waitFor();
    assert.equal(await review.getAttribute('href'),'https://g.page/r/test/review');
    assert.equal(await review.getAttribute('target'),'_blank');
    assert.match(await review.getAttribute('rel'),/noreferrer/);
    assert.equal(await receipt.getByText('₹544.00',{exact:true}).first().innerText(),'₹544.00');
    for(const width of [320,360,390,430]){
      await receipt.setViewportSize({width,height:844});
      assert.ok(await receipt.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+1),'receipt overflow at '+width);
    }
    const viewReceipt=receipt.getByRole('button',{name:'View receipt',exact:true});
    assert.equal(await viewReceipt.getAttribute('aria-expanded'),'false');
    assert.equal(await receipt.getByRole('heading',{name:'PAYMENT RECEIPT',exact:true}).count(),0);
    assert.equal(await receipt.getByRole('button',{name:'Download PDF'}).count(),0);
    await viewReceipt.click();
    await receipt.getByText('Paneer Tikka',{exact:true}).waitFor();
    assert.equal(await receipt.getByRole('button',{name:'Hide receipt',exact:true}).getAttribute('aria-expanded'),'true');
    for(const width of [320,360,390,430]){
      await receipt.setViewportSize({width,height:844});
      assert.ok(await receipt.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+1),'expanded receipt overflow at '+width);
    }
    await receipt.getByRole('heading',{name:/spice avenue/i}).waitFor();
    assert.ok(await receipt.getByText('Madhapur, Hyderabad, Telangana',{exact:true}).isVisible());
    assert.ok(await receipt.getByText('GSTIN: 36ABCDE1234F1Z5',{exact:true}).isVisible());
    await receipt.evaluate(()=>{const texts=[];const old=CanvasRenderingContext2D.prototype.fillText;CanvasRenderingContext2D.prototype.fillText=function(value,...args){texts.push(String(value));return old.call(this,value,...args)};window.__receiptTexts=texts;});
    const downloadPromise=receipt.waitForEvent('download');
    await receipt.getByRole('button',{name:'Download PDF'}).click();
    const download=await downloadPromise;
    const pdf=fs.readFileSync(await download.path());
    assert.equal(pdf.subarray(0,8).toString(),'%PDF-1.4');
    assert.match(pdf.toString('latin1'),/\/MediaBox \[0 0 226\.772 /);
    const printed=await receipt.evaluate(()=>window.__receiptTexts.join(' '));
    for(const text of ['Spice Avenue','Madhapur, Hyderabad, Telangana','GSTIN: 36ABCDE1234F1Z5','Paneer Tikka','₹544.00','TOTAL PAID']) assert.ok(printed.includes(text),'PDF includes '+text);
    await receipt.getByRole('button',{name:'Hide receipt',exact:true}).click();
    assert.equal(await receipt.getByRole('heading',{name:'PAYMENT RECEIPT',exact:true}).count(),0);
    assert.equal(await receipt.getByRole('button',{name:'Download PDF'}).count(),0);
    await viewReceipt.click();
    await receipt.getByRole('heading',{name:'PAYMENT RECEIPT',exact:true}).waitFor();
    console.log('PASS collapsed by default, expand, collapse, reopen and downloadable PDF');
    await receipt.getByRole('button',{name:'Rate your visit',exact:true}).click();
    const oneStar=receipt.getByRole('radio',{name:'1 star',exact:true});
    await oneStar.focus();await oneStar.press('Space');assert.ok(await oneStar.isChecked());
    await receipt.getByLabel('Anything else? (Optional)',{exact:true}).fill('Synthetic feedback');
    await receipt.getByRole('button',{name:'Submit rating'}).click();
    await receipt.getByText('Thank you for rating your visit!').waitFor();
    assert.ok(await review.isVisible(),'Google review is still available after a one-star rating');
    const calls=await receipt.evaluate(()=>JSON.parse(sessionStorage.getItem('receipt-rpc-calls')||'[]'));
    assert.equal(calls[0].name,'submit_visit_rating');
    assert.equal(calls[0].args.p_rating,1);
    await receipt.goto(origin+'/receipt-no-google');
    await receipt.getByRole('button',{name:'Rate your visit',exact:true}).waitFor();
    assert.equal(await receipt.getByRole('link',{name:'Write a Google review'}).count(),0);
    await receipt.getByRole('button',{name:'View receipt',exact:true}).click();
    await receipt.getByRole('heading',{name:'PAYMENT RECEIPT',exact:true}).waitFor();
    assert.equal(await receipt.getByText(/^GSTIN:/).count(),0);
    assert.deepEqual(errors,[]);
    console.log('PASS paid receipt on four mobile widths, receipt detail, optional Google link and private feedback without review gating');
    await context.close();
  }finally{
    if(browser)await browser.close();
    if(server.listening)await new Promise(resolve=>server.close(resolve));
    fs.rmSync(output,{recursive:true,force:true});
  }
})().catch(err=>{console.error(err);process.exitCode=1;});
