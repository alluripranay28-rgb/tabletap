import React, {useEffect, useState} from 'react';
import {createRoot} from 'react-dom/client';
import {Receipt, type ReceiptData} from '../../apps/web/src/app/r/[token]/receipt';
import {OrderTracker, type TrackedOrder} from '../../apps/web/src/app/t/[code]/order-tracker';
import {GuestLocaleProvider} from '../../apps/web/src/app/t/[code]/locale';
import {themeVars} from '@tabletap/shared';
import {serverClockAnchor} from '../../apps/web/src/lib/order-tracking';

const storageKey = 'tabletap-browser-test-orders';
const stages = ['received','accepted','preparing','ready','served'];
function sample(n: number, seconds: number): TrackedOrder {
  const now = Date.now();
  return {id: String(n), order_number: 1040+n, sequence_in_session:n, status:'preparing',
    placed_at:new Date(now).toISOString(), promised_minutes:15, estimated_ready_at:new Date(now+seconds*1000).toISOString(),
    order_items:[{id:String(n),item_name_snapshot:n===1?'Paneer Tikka':'Vegetable Biryani',
      variant_name_snapshot:null,quantity:1,status:'preparing',line_total_paise:26900}]};
}
const load = (): TrackedOrder[] => JSON.parse(localStorage.getItem(storageKey)??'null')??[sample(1,900)];
const clock = () => {const now=performance.now();return serverClockAnchor(new Date().toISOString(),now,now)!;};
function Fixture(){
  const [orders,setOrders]=useState(load);
  const [anchor,setAnchor]=useState(clock);
  const [selected,setSelected]=useState('1');
  useEffect(()=>{
    const update=(event:StorageEvent)=>{
      if(event.key===storageKey&&event.newValue){setOrders(JSON.parse(event.newValue));setAnchor(clock());}
    };
    window.addEventListener('storage',update);
    return ()=>window.removeEventListener('storage',update);
  },[]);
  function change(next:TrackedOrder[]){
    localStorage.setItem(storageKey,JSON.stringify(next));setOrders(next);setAnchor(clock());
  }
  function stage(next:string){
    const status=next==='received'?'pending':next;
    change(orders.map(o=>o.id===selected?{...o,status,order_items:o.order_items.map(i=>({...i,status}))}:o));
  }
  function estimate(seconds:number){
    change(orders.map(o=>o.id===selected?{...o,estimated_ready_at:new Date(Date.now()+seconds*1000).toISOString()}:o));
  }
  return <div className="themed" style={themeVars('classic',{primary:'#C2410C',accent:'#F59E0B'}) as React.CSSProperties}>
    <GuestLocaleProvider restaurantId="tracking-test" defaultLocale="en">
      <OrderTracker orders={orders} clock={anchor} timezone="Asia/Kolkata" tableLabel="7"/>
    </GuestLocaleProvider>
    <div aria-label="Synthetic kitchen controls" style={{display:'flex',flexWrap:'wrap',gap:8,padding:12}}>
      {stages.map(s=><button key={s} onClick={()=>stage(s)}>{s}</button>)}
      <button onClick={()=>estimate(3)}>ETA 3s</button><button onClick={()=>estimate(300)}>ETA 5m</button>
      <button onClick={()=>change([...orders,sample(2,480)])} disabled={orders.length>1}>Add order</button>
      <label>Order<select aria-label="Order to simulate" value={selected} onChange={e=>setSelected(e.target.value)}>{orders.map(o=><option key={o.id} value={o.id}>{o.id}</option>)}</select></label>
    </div>
  </div>;
}
const receipt: ReceiptData = {
  restaurant_name: 'Spice Avenue', branch_name: 'Main', table_label: '7', invoice_number: 'SA-INV-581',
  receipt_number: 'SA-RCP-100', total_paise: 54400, issued_at: '2026-12-26T09:00:00Z',
  payment_methods: ['upi'], logo_url: null, menu_theme_key: 'classic', brand_primary: '#C2410C',
  brand_accent: '#F59E0B', thank_you_message: null, branch_address: 'Madhapur, Hyderabad, Telangana', branch_phone: null,
  gstin: location.pathname.includes('no-google') ? null : '36ABCDE1234F1Z5', timezone: 'Asia/Kolkata',
  review_url: location.pathname.includes('no-google') ? null : 'https://g.page/r/test/review',
  lines: [{description: 'Paneer Tikka', variant: null, addons: null, quantity: 2, total_paise: 54400}],
};
createRoot(document.getElementById('root')!).render(location.pathname.startsWith('/receipt')
  ? <Receipt token={'r'.repeat(32)} data={receipt}/> : <Fixture/>);
