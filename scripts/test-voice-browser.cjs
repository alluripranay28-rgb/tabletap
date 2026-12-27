// Real browser microphone/MediaRecorder with a synthetic microphone. No live data.
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),http=require('node:http'),assert=require('node:assert/strict');
const webpack=require('next/dist/compiled/webpack/webpack-lib'),{chromium,devices}=require('playwright');
const root=path.resolve(__dirname,'..'),out=fs.mkdtempSync(path.join(os.tmpdir(),'tt-voice-browser-'));
const build=()=>new Promise((resolve,reject)=>webpack({mode:'production',context:root,
  entry:path.join(__dirname,'voice-browser/fixture.tsx'),output:{path:out,filename:'bundle.js'},
  resolve:{extensions:['.tsx','.ts','.js'],alias:{'@tabletap/shared':path.join(root,'packages/shared/src/index.ts')}},
  module:{rules:[{test:/\.tsx?$/,exclude:/node_modules/,use:path.join(__dirname,'tracking-browser/ts-loader.cjs')}]},
  optimization:{minimize:false}},(error,stats)=>error||stats.hasErrors()?reject(error??new Error(stats.toString({errors:true}))):resolve()));
const server=http.createServer((req,res)=>{if(req.url==='/bundle.js'){res.setHeader('Content-Type','text/javascript');return res.end(fs.readFileSync(path.join(out,'bundle.js')));}
  res.setHeader('Content-Type','text/html');res.end('<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div><script src="/bundle.js"></script>');});
(async()=>{let browser;
  try{
    await build();await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
    const origin='http://127.0.0.1:'+server.address().port;
    browser=await chromium.launch({headless:true,args:['--use-fake-device-for-media-stream','--use-fake-ui-for-media-stream']});
    for(const device of ['Pixel 7','iPhone 13']){
      const context=await browser.newContext({...devices[device],defaultBrowserType:undefined,permissions:['microphone']});
      await context.route('**/*',route=>route.request().url().startsWith(origin+'/')?route.continue():route.abort());
      const page=await context.newPage();const errors=[];page.on('pageerror',e=>errors.push(e.message));
      await page.goto(origin);
      await page.getByLabel('Language').selectOption('te');
      await page.getByLabel('Clip type').selectOption('table');
      await page.getByLabel('Clip key').fill('17');
      await page.getByRole('button',{name:/Start recording/}).click();
      await page.getByRole('button',{name:'Stop recording'}).waitFor();
      await page.waitForTimeout(700);await page.getByRole('button',{name:'Stop recording'}).click();
      await page.waitForFunction(()=>/^te_table_17\.(webm|mp4|ogg|wav|mp3)$/.test(document.querySelector('output').textContent));
      await page.locator('audio').waitFor();
      assert.ok((await page.locator('audio').getAttribute('src')).startsWith('blob:'));
      await page.locator('audio').evaluate(a=>a.play());
      assert.deepEqual(errors,[]);
      console.log('PASS simulated '+device+' viewport: microphone recording, dynamic filename, playable preview (Chromium)');
      await context.close();
    }
  }finally{await browser?.close();server.close();fs.rmSync(out,{recursive:true,force:true});}
})().catch(e=>{console.error(e);process.exitCode=1;});
