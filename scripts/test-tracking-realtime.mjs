/** Real Supabase WebSocket + PostgREST smoke test on a disposable local stack.
 * Run only after supabase start and local seed. No production credentials. */
import assert from 'node:assert/strict';
import {createClient} from '@supabase/supabase-js';
import {SignJWT} from 'jose';
import {trackingStage} from '../apps/web/src/lib/order-tracking.ts';
const {API_URL,ANON_KEY,SERVICE_ROLE_KEY,JWT_SECRET,APPROVED_LOCAL_REALTIME}=process.env;
if(APPROVED_LOCAL_REALTIME!=='YES'||!API_URL||!['127.0.0.1','localhost'].includes(new URL(API_URL).hostname)
  ||!ANON_KEY||!SERVICE_ROLE_KEY||!JWT_SECRET)throw Error('Refusing non-local Supabase or missing disposable local credentials');
const auth={persistSession:false,autoRefreshToken:false};
const admin=createClient(API_URL,SERVICE_ROLE_KEY,{auth});
const clients=[];
const unwrap=({data,error},label)=>{if(error)throw Error(label+': '+error.message);return data;};
const rpc=async(client,name,args)=>unwrap(await client.rpc(name,args),name);
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
async function until(fn,label,timeout=12000){
  const finish=Date.now()+timeout;
  while(Date.now()<finish){if(await fn())return;await sleep(100);}
  throw Error('Timed out: '+label);
}
async function guest(code){
  const opened=await rpc(admin,'open_guest_device',{p_public_code:code,p_guest_count:2});
  const token=await new SignJWT({role:'anon',dining_session_id:opened.session_id,restaurant_id:opened.restaurant.id,
    branch_id:opened.branch.id,table_id:opened.table.id}).setProtectedHeader({alg:'HS256',typ:'JWT'}).setIssuer('tabletap')
    .setAudience('anon').setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(JWT_SECRET));
  const client=createClient(API_URL,ANON_KEY,{accessToken:async()=>token});
  clients.push(client);return {client,id:opened.session_id,events:[]};
}
async function staff(role,id){
  const email=role+'@local-tabletap.test',password='Local-Only-Integration-Password!';
  const user=unwrap(await admin.auth.admin.createUser({email,password,email_confirm:true}),'create local staff').user;
  unwrap(await admin.from('staff').update({auth_user_id:user.id}).eq('id',id).select('id').single(),'link local staff');
  const client=createClient(API_URL,ANON_KEY,{auth});
  unwrap(await client.auth.signInWithPassword({email,password}),'local staff login');clients.push(client);return client;
}
async function subscribe(g, scope='session', event='event'){
  // The disposable stack restarts its gateway during db reset. A socket may
  // briefly fail before the gateway is listening, even after PostgREST works.
  // Retry only the initial subscription, never event delivery or assertions.
  let last;
  for(let attempt=1;attempt<=4;attempt++){
    const channel=g.client.channel(scope+':'+g.id,{config:{private:true}})
      .on('broadcast',{event},message=>g.events.push(message.payload));
    try{
      await new Promise((resolve,reject)=>{
        const guard=setTimeout(()=>reject(Error('Private channel timed out')),15000);
        channel.subscribe((status,error)=>{if(status==='SUBSCRIBED'){clearTimeout(guard);resolve();}
          else if(['CHANNEL_ERROR','TIMED_OUT'].includes(status)){clearTimeout(guard);reject(Error('Private channel '+status+(error?.message?' '+error.message:'')));}});
      });
      return channel;
    }catch(error){
      last=error;await g.client.removeChannel(channel);
      if(attempt<4){console.warn('Local Realtime initial join retry',attempt,error.message);await sleep(attempt*2000);}
    }
  }
  throw last;
}
const snapshot=async g=>rpc(g.client,'guest_session_snapshot');
async function bothEvent(a,b,key,subject){
  const has=g=>g.events.some(e=>e.event_key===key&&e.subject_id===subject);
  await until(()=>has(a)&&has(b),key+' delivered to both devices');
}
try{
  const a=await guest('SG001IND'),b=await guest('SG001IND'),other=await guest('SG002IND');
  assert.equal(a.id,b.id);assert.notEqual(a.id,other.id);
  await Promise.all([subscribe(a),subscribe(b),subscribe(other)]);
  const kitchen=await staff('kitchen','44444444-0000-0000-0000-000000000004');
  const waiter=await staff('waiter','44444444-0000-0000-0000-000000000005');
  const kitchenFeed={client:kitchen,id:'44444444-0000-0000-0000-000000000004',events:[]};
  const waiterFeed={client:waiter,id:'44444444-0000-0000-0000-000000000005',events:[]};
  await Promise.all([subscribe(kitchenFeed,'staff','notification'),subscribe(waiterFeed,'staff','notification')]);
  async function notificationFor(feed,event,subject){
    const rows=unwrap(await feed.client.from('notifications').select('id,event_key,recipient_staff_id')
      .eq('recipient_staff_id',feed.id).eq('event_key',event).eq('subject_id',subject),'notification lookup');
    assert.equal(rows.length,1);
    await until(()=>feed.events.some(e=>e.id===rows[0].id),event+' private wake-up');
    return rows[0].id;
  }
  async function order(request){
    return rpc(a.client,'place_order',{p_session_id:a.id,p_client_request_id:request,p_items:[{item_id:'88888888-0000-0000-0000-000000000001',quantity:1}],
      p_latitude:12.971599,p_longitude:77.641220,p_accuracy:15,p_instructions:null});
  }
  const first=await order('local-realtime-order-001');
  const snap=await snapshot(a);
  const o=snap.orders.find(o=>o.id===first.order_id);assert.ok(o);assert.ok(snap.server_now);
  await bothEvent(a,b,'order.placed',o.id);
  const kitchenAlert=await notificationFor(kitchenFeed,'order.placed',o.id);
  assert.ok(!waiterFeed.events.some(e=>e.id===kitchenAlert),'kitchen alert never goes to waiter');
  assert.equal(trackingStage(o),'received');
  const item=o.order_items[0].id;
  for(const stage of ['accepted','preparing','ready']){
    await rpc(kitchen,'update_kitchen_item_status',{p_order_item_id:item,p_status:stage});
    await bothEvent(a,b,'item.'+stage,item);
    for(const g of [a,b])assert.equal(trackingStage((await snapshot(g)).orders.find(x=>x.id===o.id)),stage);
  }
  const readyAlert=await notificationFor(waiterFeed,'item.ready',item);
  assert.ok(!kitchenFeed.events.some(e=>e.id===readyAlert),'ready alert never goes to kitchen');
  unwrap(await waiter.from('staff').update({sound_language:'te',sound_volume:0.5}).eq('id',waiterFeed.id),'set personal voice');
  const [voice]=await rpc(waiter,'staff_voice_context',{p_notification:readyAlert});
  assert.equal(voice.language,'te');assert.equal(Number(voice.volume),0.5);
  assert.ok(voice.table_label,'ready alert resolves actual table');
  const [delivery]=await rpc(waiter,'staff_voice_delivery',{p_notification:readyAlert});
  assert.equal(delivery.language,'te');assert.equal(Number(delivery.volume),0.5);
  assert.equal(delivery.table_label,voice.table_label);
  assert.equal(delivery.event_key,'item.ready');assert.ok(Array.isArray(delivery.clips));
  assert.deepEqual(await rpc(kitchen,'staff_voice_delivery',{p_notification:readyAlert}),[]);
  assert.ok((await a.client.rpc('staff_voice_delivery',{p_notification:readyAlert})).error,'guest cannot request voice delivery');
  assert.deepEqual(await rpc(kitchen,'staff_voice_context',{p_notification:readyAlert}),[]);
  const owner=await staff('owner','44444444-0000-0000-0000-000000000001');
  await rpc(owner,'set_restaurant_voice_enabled',{p_enabled:false});
  assert.deepEqual(await rpc(waiter,'staff_voice_context',{p_notification:readyAlert}),[]);
  assert.deepEqual(await rpc(waiter,'staff_voice_delivery',{p_notification:readyAlert}),[]);
  await rpc(owner,'set_restaurant_voice_enabled',{p_enabled:true});
  assert.equal((await rpc(waiter,'staff_voice_delivery',{p_notification:readyAlert})).length,1);
  console.log('PASS private staff alert, optimized delivery RPC, personal language/volume, dynamic table, guest denial and restaurant mute via PostgREST');
  // Separate live order, then update its ETA without changing stage.
  const second=await order('local-realtime-order-002');
  const secondSnap=(await snapshot(a)).orders.find(o=>o.id===second.order_id);
  assert.ok(secondSnap);assert.notEqual(secondSnap.id,o.id);
  const adjusted=await rpc(kitchen,'adjust_order_eta',{p_order_id:secondSnap.id,p_minutes_remaining:22});
  await bothEvent(a,b,'order.eta_updated',secondSnap.id);
  const after=await snapshot(b);
  assert.equal(Date.parse(after.orders.find(x=>x.id===secondSnap.id).estimated_ready_at),Date.parse(adjusted.estimated_ready_at));
  assert.equal(trackingStage(after.orders.find(x=>x.id===secondSnap.id)),'received');
  assert.equal(trackingStage(after.orders.find(x=>x.id===o.id)),'ready');
  await rpc(waiter,'mark_item_served',{p_order_item_id:item});await bothEvent(a,b,'item.served',item);
  assert.equal(trackingStage((await snapshot(b)).orders.find(x=>x.id===o.id)),'served');
  assert.equal((await snapshot(other)).orders.length,0);
  assert.ok(!other.events.some(e=>[o.id,secondSnap.id,item].includes(e.subject_id)),'no events leak to another table');
  console.log('PASS real private Supabase Realtime WebSockets: two guest devices, kitchen stages, server ETA, independent second order, waiter serve, other-table isolation');
}finally{await Promise.allSettled(clients.map(c=>c.removeAllChannels()));}
