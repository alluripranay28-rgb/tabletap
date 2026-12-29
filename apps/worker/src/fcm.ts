import type { NativeVoice } from './native-voice.ts';
import { readFile } from 'node:fs/promises';
import { createSign } from 'node:crypto';

type Credential = { project_id: string; client_email: string; private_key: string };
let cached: { token: string; expires: number; identity: string } | undefined;
const refreshing = new Map<string, Promise<string>>();
const b64 = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');

async function accessToken(c: Credential): Promise<string> {
  const identity = c.project_id + ':' + c.client_email;
  if (cached?.identity === identity && cached.expires > Date.now() + 60000) return cached.token;
  const pending = refreshing.get(identity);
  if (pending) return pending;
  const promise = exchangeToken(c, identity);
  refreshing.set(identity, promise);
  try { return await promise; } finally { refreshing.delete(identity); }
}

async function exchangeToken(c: Credential, identity: string): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const unsigned = b64({alg:'RS256',typ:'JWT'}) + '.' + b64({
    iss:c.client_email, scope:'https://www.googleapis.com/auth/firebase.messaging',
    aud:'https://oauth2.googleapis.com/token', iat:now, exp:now+3600
  });
  const signature = createSign('RSA-SHA256').update(unsigned).sign(c.private_key,'base64url');
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method:'POST', body:new URLSearchParams({
      grant_type:'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion:unsigned+'.'+signature
    }), signal:AbortSignal.timeout(15000)
  });
  if (!res.ok) throw new Error('FCM authentication failed: '+res.status);
  const data = await res.json() as {access_token:string;expires_in:number};
  cached = {token:data.access_token,expires:Date.now()+data.expires_in*1000,identity};
  return cached.token;
}

export async function sendAndroidPush(token:string, payload:{title:string;body:string;url:string;tag:string;priority:number}, voice?:NativeVoice): Promise<'ok'|'gone'|'failed'> {
  const path = process.env.GOOGLE_APPLICATION_CREDENTIALS;
  if (!path) throw new Error('FCM credentials not configured');
  const c = JSON.parse(await readFile(path,'utf8')) as Credential;
  const access = await accessToken(c);
  const standard = {token,notification:{title:payload.title,body:payload.body},
    data:{url:payload.url,tag:payload.tag},
    android:{priority:'HIGH',ttl:'600s',notification:{channel_id:'tabletap_staff',tag:payload.tag,sound:'default',default_vibrate_timings:true,notification_priority:'PRIORITY_HIGH'}}};
  let message:object=standard;
  if (voice) {
    const makeData=(v:NativeVoice)=>({tabletap_voice:'1',voice:JSON.stringify(v),title:payload.title,body:payload.body,url:payload.url,tag:payload.tag});
    let data=makeData(voice);
    if(Buffer.byteLength(JSON.stringify(data))>3400 && voice.fallback) data=makeData({...voice,clips:[]});
    if(Buffer.byteLength(JSON.stringify(data))<=3400) message={token,data,android:{priority:'HIGH',ttl:'600s'}};
  }
  const res = await fetch('https://fcm.googleapis.com/v1/projects/'+encodeURIComponent(c.project_id)+'/messages:send',{
    method:'POST', headers:{Authorization:'Bearer '+access,'Content-Type':'application/json'},
    body:JSON.stringify({message}),
    signal:AbortSignal.timeout(15000)
  });
  if(res.ok) return 'ok';
  const error = await res.json().catch(()=>null) as {error?:{details?:Array<{errorCode?:string}>}} | null;
  if(error?.error?.details?.some(d=>d.errorCode==='UNREGISTERED')) return 'gone';
  return 'failed';
}
