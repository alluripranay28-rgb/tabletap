// Read only the same anonymous publication that powers the public homepage.
// The browser-visible anon/publishable key is not a privileged credential.
// Never print or write the key, and never access staff/restaurant data.
import { writeFile } from 'node:fs/promises';
const homepage = new URL('https://mytabletap.tech');
const db = new URL('https://jpqdsybyovomkaisrlmp.supabase.co');
const ref = db.hostname.split('.')[0];
const output = process.argv[2];
if (!output) throw new Error('Specify an ephemeral publication output file');
async function read(url, options={}) {
  const response = await fetch(url, {redirect:'error',signal:AbortSignal.timeout(20000),...options});
  if (!response.ok) throw new Error('Public read failed: '+response.status+' '+url.pathname);
  return response.text();
}
const html = await read(new URL('/login',homepage));
// Next emits scripts from its public static directory. Only same-origin
// scripts are read, and only an explicitly anonymous project token is used.
const scripts = [...new Set([...html.matchAll(/<script\b[^>]*\bsrc="([^"]+)"/g)].map(m=>new URL(m[1],homepage).href))]
  .map(s=>new URL(s)).filter(u=>u.origin===homepage.origin&&u.pathname.startsWith('/_next/static/')).slice(0,35);
let key;
for (const script of scripts) {
  const js = await read(script);
  for (const token of js.match(/eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g)??[]) {
    try {
      const payload=JSON.parse(Buffer.from(token.split('.')[1],'base64url'));
      if(payload.role==='anon'&&payload.ref===ref){key=token;break;}
    } catch {}
  }
  if (!key && js.includes(db.origin)) key=js.match(/sb_publishable_[A-Za-z0-9_-]+/g)?.[0];
  if(key)break;
}
if(!key)throw new Error('No public anonymous project key in public login assets; staging gate cannot run safely');
const url=new URL('/rest/v1/website_publications',db);
url.searchParams.set('select','version_no,published_at,snapshot');
url.searchParams.set('is_current','eq.true');
const headers={apikey:key,accept:'application/vnd.pgrst.object+json'};
if(key.startsWith('eyJ'))headers.authorization='Bearer '+key;
const publication=JSON.parse(await read(url,{headers}));
if(!publication?.snapshot?.documents?.homepage?.headline || !publication.snapshot.documents.homepage.hero_image)
  throw new Error('Public homepage publication is incomplete');
await writeFile(output,JSON.stringify(publication),{mode:0o600});
console.log('Staging fixture: current public marketing publication version '+publication.version_no+'; no private data');
