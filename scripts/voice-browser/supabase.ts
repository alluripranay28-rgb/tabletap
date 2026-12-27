// Browser-only fixture: real audio element, fake Supabase responses. The
// separate local Supabase test exercises actual authenticated WebSockets.
const notifications: Record<string,unknown>[]=[];
let notify=(_message: {payload: {id: string}})=>{};
let statusChanged=(_status:string)=>{};
let lastId='';
let failNext=false;
let allowed=true;
const staffId='test-staff';
const stamp=()=>new Date().toISOString();
const stats={deliveries:0,reads:0};
const test={
  stats,
  enqueue(id:string, broadcast=true) {
    id = '00000000-0000-0000-0000-' + id.padStart(12,'0');
    lastId=id;
    notifications.push({id,restaurant_id:'r',branch_id:'b',recipient_staff_id:staffId,event_key:'item.ready',
      title:'Ready',payload:{},created_at:stamp(),read_at:null,acknowledged_at:null,dismissed_at:null,expires_at:null});
    if(broadcast) notify({payload:{id}});
  },
  repeat(){notify({payload:{id:lastId}});},
  failOnce(){failNext=true;},
  status(value:string){statusChanged(value);},
  allow(value:boolean){allowed=value;},
};
Object.assign(window,{__voiceTest:test});
export function createClient() {
  const query={
    select(){return query;},eq(){return query;},is(){return query;},gte(){return query;},order(){return query;},
    limit(){stats.reads++;return Promise.resolve({data:notifications.slice().reverse(),error:null});},
  };
  const channel={
    on(_type:string,_filter:unknown,callback:typeof notify){notify=callback;return channel;},
    subscribe(callback:(status:string)=>void){statusChanged=callback;callback('SUBSCRIBED');return channel;},
  };
  return {
    from(){return query;},channel(){return channel;},removeChannel(){notify=()=>{};return Promise.resolve();},
    rpc(name:string,args:Record<string,unknown>){
      if(name==='staff_voice_delivery'){
        stats.deliveries++;
        if(failNext){failNext=false;return Promise.resolve({data:null,error:{message:'temporary'}});}
        const found=notifications.find(row=>row.id===args.p_notification);
        return Promise.resolve({data:allowed&&found?[{language:'te',volume:.5,table_label:'17',
          event_key:'item.ready',title:'Ready',clips:[{seq:2,audio_url:'/clip.wav?table'},{seq:3,audio_url:'/clip.wav?event'}]}]:[],error:null});
      }
      throw Error('Unexpected RPC '+name);
    }
  };
}
