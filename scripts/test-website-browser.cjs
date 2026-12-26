// Test the real production build with fake CMS content and synthetic image
// responses. No hosted Supabase, real restaurant data, or deployment.
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { createServer } = require('node:net');
const path = require('node:path');
const assert = require('node:assert/strict');
const sharp = require('sharp');
const { chromium } = require('playwright');
const root = path.resolve(__dirname,'..');
const web = path.join(root,'apps/web');
const site = 'https://ci.invalid/storage/v1/object/public/website-media/site/';
async function freePort() {
  const probe = createServer();
  await new Promise(resolve=>probe.listen(0,'127.0.0.1',resolve));
  const port = probe.address().port;
  await new Promise(resolve=>probe.close(resolve));
  return port;
}
const delay = ms=>new Promise(resolve=>setTimeout(resolve,ms));
(async()=>{
  const port = await freePort(), origin = 'http://127.0.0.1:'+port;
  const server = spawn(process.execPath,[path.join(root,'node_modules/next/dist/bin/next'),'start','-H','127.0.0.1','-p',String(port)],{
    cwd:web, env:{...process.env,NODE_OPTIONS:'--require '+path.join(__dirname,'website-browser/mock.cjs'),
      NEXT_PUBLIC_SUPABASE_URL:'https://ci.invalid',NEXT_PUBLIC_SUPABASE_ANON_KEY:'ci-placeholder-anon-key',
      NEXT_PUBLIC_APP_URL:origin,WHATSAPP_ENABLED:'false'}, stdio:['ignore','pipe','pipe'],
  });
  const logs=[]; server.stdout.on('data',b=>logs.push(b.toString()));server.stderr.on('data',b=>logs.push(b.toString()));
  let browser;
  try {
    for(let i=0;i<100;i++){
      if(server.exitCode!==null)throw Error(logs.join(''));
      try {if((await fetch(origin)).ok)break;}catch{}
      if(i===99)throw Error('Local production server unavailable: '+logs.join(''));
      await delay(150);
    }
    const hero=await sharp({create:{width:700,height:1500,channels:3,background:'#fde9cb'}}).webp().toBuffer();
    const card=await sharp({create:{width:1200,height:840,channels:3,background:'#eaa364'}}).webp().toBuffer();
    browser=await chromium.launch({headless:true,...(process.env.CHROMIUM_EXECUTABLE?{executablePath:process.env.CHROMIUM_EXECUTABLE}:{}),args:['--no-sandbox']});
    for(const width of [320,390,1280]){
      const context=await browser.newContext({viewport:{width,height:844},isMobile:width<600,hasTouch:width<600,deviceScaleFactor:width<600?2:1,reducedMotion:'reduce'});
      let deliverHero;const heroGate=new Promise(resolve=>{deliverHero=resolve;});
      await context.route('**/*',async route=>{
        const url = new URL(route.request().url());
        if(url.origin===origin && url.pathname==='/_next/image'){
          const source=url.searchParams.get('url');
          if(source===site+'screens/guest-welcome.jpg'){
            await heroGate; return route.fulfill({status:200,contentType:'image/webp',body:hero});
          }
          if(source===site+'brand/fewer-mistakes.webp') return route.fulfill({status:200,contentType:'image/webp',body:card});
          return route.abort();
        }
        if(url.origin===origin)return route.continue();
        if(url.origin==='https://custom.invalid'||url.origin==='https://ci.invalid')return route.fulfill({status:200,contentType:'image/webp',body:card});
        return route.abort();
      });
      const page=await context.newPage(), errors=[];
      page.on('pageerror',error=>errors.push(error.message));
      await page.goto(origin,{waitUntil:'domcontentloaded'});
      const image=page.locator('section#top img');
      await image.waitFor();
      assert.equal(await image.getAttribute('width'),'700');
      assert.equal(await image.getAttribute('height'),'1500');
      assert.equal(await image.getAttribute('fetchpriority'),'high');
      assert.match(await image.getAttribute('srcset'),/_next\/image/);
      assert.equal(await page.locator('#journey ol > li').count(),2);
      assert.equal(await page.locator('#journey ol > :not(li)').count(),0);
      await page.keyboard.press('Tab');
      assert.equal(await page.locator(':focus').getAttribute('class'),'site-skip-link');
      await page.keyboard.press('Enter');
      assert.equal(await page.locator(':focus').getAttribute('id'),'main-content');
      const before=await image.boundingBox();
      assert.ok(before && before.height>400, 'space must be reserved before image response');
      deliverHero();
      await image.evaluate(el=>el.decode());
      const after=await image.boundingBox();
      assert.ok(Math.abs(before.height-after.height)<1 && Math.abs(before.width-after.width)<1,'hero shifted on image arrival');
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),'horizontal overflow');
      assert.equal(await page.getByRole('button',{name:'Sign up'}).isDisabled(),true);
      assert.equal(await page.locator('meta[name=robots]').getAttribute('content'),'noindex, nofollow');
      assert.equal(new URL(await page.locator('link[rel=canonical]').getAttribute('href')).href,'https://mytabletap.tech/');
      assert.equal(await page.locator('img[src="https://custom.invalid/custom.jpg"]').count(),1);
      assert.equal(await page.locator('img[src="'+site+'flow/guest.gif"]').count(),1);
      await page.getByText('Does it work?',{exact:true}).click();
      assert.ok(await page.getByText('Yes.',{exact:true}).isVisible());
      assert.deepEqual(errors,[]);
      console.log('PASS homepage '+width+'px: stable hero '+after.width.toFixed(1)+' × '+after.height.toFixed(1)+', CMS fallback, signup and FAQ');
      await context.close();
    }
    // Indexing off is a real admin decision, and private destinations remain protected.
    const robots = await (await fetch(origin+'/robots.txt')).text();
    assert.match(robots,/Disallow: \/t\//);
    assert.match(robots,/Disallow: \/r\//);
    assert.doesNotMatch(robots,/Sitemap:/);
    assert.doesNotMatch(await (await fetch(origin+'/sitemap.xml')).text(),/<loc>/);
    assert.equal((await fetch(origin+'/login',{redirect:'manual'})).headers.get('x-robots-tag'),'noindex, nofollow');
    assert.equal((await fetch(origin+'/admin',{redirect:'manual'})).headers.get('x-robots-tag'),'noindex, nofollow');
    const noJs=await browser.newContext({javaScriptEnabled:false,viewport:{width:390,height:844}});
    await noJs.route('**/*',route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());
    const noJsPage=await noJs.newPage();
    await noJsPage.goto(origin,{waitUntil:'domcontentloaded'});
    assert.equal(await noJsPage.locator('#top h1').evaluate(el=>getComputedStyle(el.closest('.reveal')).opacity),'1');
    await noJs.close();
    // The public image proxy must not become an open outbound URL fetcher.
    const denied=await fetch(origin+'/_next/image?url='+encodeURIComponent('https://untrusted.invalid/photo.jpg')+'&w=640&q=75');
    assert.equal(denied.status,400);
    console.log('PASS untrusted image origin rejected by Next image endpoint');
  }finally{
    await browser?.close();
    if(server.exitCode===null){server.kill();await once(server,'exit');}
  }
})().catch(error=>{console.error(error);process.exitCode=1;});
