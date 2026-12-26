// Real production build, public marketing fixture, real public image proxy.
// Three fresh mobile Lighthouse navigations. First uses a cold server image
// cache; subsequent visits use the warmed proxy but a fresh browser profile.
const fs=require('node:fs/promises');
const path=require('node:path');
const {spawn}=require('node:child_process');
const {once}=require('node:events');
const assert=require('node:assert/strict');
const root=path.resolve(__dirname,'../..');
const web=path.join(root,'apps/web');
const out=path.resolve(process.env.STAGING_RESULTS||'/tmp/tabletap-lighthouse');
const url='http://127.0.0.1:3399';
const wait=ms=>new Promise(r=>setTimeout(r,ms));
(async()=>{
  await fs.mkdir(out,{recursive:true});
  assert.ok(process.env.STAGING_PUBLICATION, 'Missing staging fixture');
  assert.ok(process.env.CHROME_PATH, 'Missing isolated Chrome path');
  const server=spawn(process.execPath,[path.join(root,'node_modules/next/dist/bin/next'),'start','-H','127.0.0.1','-p','3399'],{
    cwd:web,env:{...process.env,NODE_OPTIONS:'--require '+path.join(__dirname,'readonly.cjs'),WHATSAPP_ENABLED:'false'},
    stdio:['ignore','pipe','pipe']
  });
  const log=[];server.stdout.on('data',x=>log.push(x.toString()));server.stderr.on('data',x=>log.push(x.toString()));
  try{
    for(let i=0;i<100;i++){
      if(server.exitCode!==null)throw new Error('Staging server exited');
      try{const result=await fetch(url,{signal:AbortSignal.timeout(4000)});if(result.ok)break;}catch{}
      if(i===99)throw Error('Staging startup failed');
      await wait(200);
    }
    const results=[];
    for(let i=0;i<3;i++){
      const report=path.join(out,'mobile-'+(i+1)+'.json');
      const cli=spawn(process.execPath,[path.join(root,'node_modules/lighthouse/cli/index.js'),url,
        '--only-categories=performance','--form-factor=mobile',
        '--chrome-flags=--headless --no-sandbox --disable-dev-shm-usage',
        '--output=json','--output-path='+report,'--quiet'],{env:process.env,stdio:['ignore','inherit','inherit']});
      const [exit]=await once(cli,'exit');assert.equal(exit,0,'Lighthouse execution');
      const r=JSON.parse(await fs.readFile(report,'utf8'));
      assert.ok(!r.runtimeError, 'Lighthouse runtime error');
      // A superficially fast broken/missing hero must not pass.
      const lcp=r.audits['largest-contentful-paint'];
      const score=Math.round(r.categories.performance.score*100);
      const cls=r.audits['cumulative-layout-shift'].numericValue;
      const requests=r.audits['network-requests']?.details?.items??[];
      const failed=requests.filter(x=>x.statusCode>=400&&x.url.includes('/_next/image'));
      assert.equal(failed.length,0,'Image optimisation errors');
      assert.ok(requests.some(x=>x.url.includes('/_next/image')&&x.url.includes('guest-welcome.jpg')&&x.statusCode===200),
        'Optimised hero successfully loaded');
      results.push({run:i+1,score,lcpMs:Math.round(lcp.numericValue),cls,tbtMs:Math.round(r.audits['total-blocking-time'].numericValue)});
      console.log('Mobile staging run '+JSON.stringify(results.at(-1)));
    }
    const medianScore=results.map(x=>x.score).sort((a,b)=>a-b)[1];
    const summary={results,medianScore,pass:medianScore>=95&&results.every(x=>x.cls<=0.1)};
    await fs.writeFile(path.join(out,'summary.json'),JSON.stringify(summary,null,2));
    console.log('STAGING_GATE '+JSON.stringify(summary));
    assert.ok(summary.pass,'Mobile performance gate did not pass (median>=95 and all CLS<=0.1)');
  }finally{
    if(server.exitCode===null){server.kill();await once(server,'exit');}
    console.log('Isolated staging server stopped');
  }
})().catch(err=>{console.error(err);process.exitCode=1;});
