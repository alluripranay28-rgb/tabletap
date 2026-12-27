// Real browser microphone/MediaRecorder with a synthetic microphone. No live data.
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),http=require('node:http'),assert=require('node:assert/strict');
const webpack=require('next/dist/compiled/webpack/webpack-lib'),{chromium,devices}=require('playwright');
const root=path.resolve(__dirname,'..'),out=fs.mkdtempSync(path.join(os.tmpdir(),'tt-voice-browser-'));
const build=()=>new Promise((resolve,reject)=>webpack({mode:'production',context:root,
  entry:path.join(__dirname,'voice-browser/fixture.tsx'),output:{path:out,filename:'bundle.js'},
  resolve:{extensions:['.tsx','.ts','.js'],alias:{'@/lib/supabase/client$':path.join(__dirname,'voice-browser/supabase.ts'),'@':path.join(root,'apps/web/src'),'@tabletap/shared':path.join(root,'packages/shared/src/voice-filenames.ts')}},
  module:{rules:[{test:/\.tsx?$/,exclude:/node_modules/,use:path.join(__dirname,'tracking-browser/ts-loader.cjs')}]},
  optimization:{minimize:false}},(error,stats)=>error||stats.hasErrors()?reject(error??new Error(stats.toString({errors:true}))):resolve()));
const wave=Buffer.alloc(44+8000);wave.write('RIFF');wave.writeUInt32LE(wave.length-8,4);wave.write('WAVEfmt ',8);wave.writeUInt32LE(16,16);wave.writeUInt16LE(1,20);wave.writeUInt16LE(1,22);wave.writeUInt32LE(8000,24);wave.writeUInt32LE(8000,28);wave.writeUInt16LE(1,32);wave.writeUInt16LE(8,34);wave.write('data',36);wave.writeUInt32LE(8000,40);wave.fill(128,44);
const server=http.createServer((req,res)=>{if(req.url.startsWith('/clip.wav')){res.setHeader('Content-Type','audio/wav');return res.end(wave);}if(req.url==='/bundle.js'){res.setHeader('Content-Type','text/javascript');return res.end(fs.readFileSync(path.join(out,'bundle.js')));}
  res.setHeader('Content-Type','text/html');res.end('<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div><script src="/bundle.js"></script>');});
(async()=>{let browser;
  try{
    await build();await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
    const origin='http://127.0.0.1:'+server.address().port;
    browser=await chromium.launch({headless:true,executablePath:process.env.TT_CHROMIUM_PATH||undefined,args:['--use-fake-device-for-media-stream','--use-fake-ui-for-media-stream']});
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
      const preview=page.locator('audio[controls]');
      await preview.waitFor();
      assert.ok((await preview.getAttribute('src')).startsWith('blob:'));
      await preview.evaluate(a=>a.play());await preview.evaluate(a=>a.pause());
      await page.evaluate(()=>{window.__played=[];document.addEventListener('playing',e=>{if(e.target instanceof HTMLAudioElement && e.target.src.includes('/clip.wav'))window.__played.push({url:e.target.src,volume:e.target.volume});},true);});
      await page.getByRole('button',{name:'Enable voice alerts'}).click();
      await page.evaluate(()=>window.__voiceTest.enqueue('first'));
      await page.waitForFunction(()=>window.__played.length===2);
      const played=await page.evaluate(()=>window.__played);
      assert.ok(played[0].url.endsWith('?table')&&played[1].url.endsWith('?event'));
      assert.equal(played[0].volume,.5);
      await page.evaluate(()=>window.__voiceTest.repeat());
      await page.waitForTimeout(1200);
      assert.equal(await page.evaluate(()=>window.__played.length),2,'duplicate wake-up must not replay');
      await page.evaluate(()=>{window.__voiceTest.allow(false);window.__voiceTest.enqueue('muted');});
      await page.waitForFunction(()=>window.__voiceTest.stats.contexts===2);
      assert.equal(await page.evaluate(()=>window.__voiceTest.stats.lookups),1,'muted event does not request audio');
      console.log('PASS '+device+' viewport: sequential table/event playback, personal volume, mute, duplicate suppression');
      assert.deepEqual(errors,[]);
      console.log('PASS simulated '+device+' viewport: microphone recording, dynamic filename, playable preview (Chromium)');
      await context.close();
    }
  }finally{await browser?.close();server.close();fs.rmSync(out,{recursive:true,force:true});}
})().catch(e=>{console.error(e);process.exitCode=1;});
