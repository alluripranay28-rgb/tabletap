// Browser-only fixture: real audio element, fake Supabase responses. The
// separate local Supabase test exercises actual authenticated WebSockets.
const notifications: Record<string,unknown>[]=[];
let notify=()=>{};
let allowed=true;
const staffId='test-staff';
const stamp=()=>new Date().toISOString();
const stats={contexts:0,lookups:0};
const test={
  stats,
  enqueue(id:string) {
    notifications.push({id,restaurant_id:'r',branch_id:'b',recipient_staff_id:staffId,event_key:'item.ready',
      title:'Ready',payload:{},created_at:stamp(),read_at:null,acknowledged_at:null,dismissed_at:null,expires_at:null});
    notify();
  },
  repeat(){notify();},
  allow(value:boolean){allowed=value;},
};
Object.assign(window,{__voiceTest:test});
export function createClient() {
  const query={
    select(){return query;},eq(){return query;},is(){return query;},gte(){return query;},order(){return query;},
    limit(){return Promise.resolve({data:notifications.slice(),error:null});},
  };
  const channel={
    on(_type:string,_filter:unknown,callback:()=>void){notify=callback;return channel;},
    subscribe(callback:(status:string)=>void){callback('SUBSCRIBED');return channel;},
  };
  return {
    from(){return query;},channel(){return channel;},removeChannel(){notify=()=>{};return Promise.resolve();},
    rpc(name:string,args:Record<string,unknown>){
      if(name==='staff_voice_context'){stats.contexts++;return Promise.resolve({data:allowed?[{language:'te',volume:.5,table_label:'17'}]:[],error:null});}
      if(name==='voice_announcement'){stats.lookups++;if(args.p_language!=='te'||args.p_table_label!=='17')throw Error('Wrong personal voice or table');
        return Promise.resolve({data:[{seq:2,audio_url:'/clip.wav?table'},{seq:3,audio_url:'/clip.wav?event'}],error:null});}
      throw Error('Unexpected RPC '+name);
    }
  };
}
