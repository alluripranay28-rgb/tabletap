'use client';
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import Link from 'next/link';
import { Card, EmptyState, Money, StatusPill } from '@/components/ui';
import { createClient } from '@/lib/supabase/client';
import { useRealtimeFeed } from '@/lib/realtime';
import { useRefreshQueue } from '@/lib/use-refresh-queue';

type Branch = { id: string; name: string };
type Floor = { table_id: string; label: string; zone: string | null; state: string; ordering_disabled: boolean; session_id: string | null; running_total_paise: number };
type Item = { order_item_id: string; order_number: number; table_label: string; item_name_snapshot: string; quantity: number; status: string; age_minutes: number; minutes_overdue: number };
type Bill = { invoice_id: string; status: string; balance_paise: number };
export function OwnerLive({ branches, initialBranchId, salesChart }: { branches: Branch[]; initialBranchId: string | null; salesChart: ReactNode }) {
  const [branchId,setBranchId] = useState(branches.find(b => b.id === initialBranchId)?.id ?? branches[0]?.id ?? '');
  if (!branchId) return <>{salesChart}<EmptyState title="No active restaurant branch" /></>;
  return <section className="space-y-3">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2 className="text-lg font-semibold text-ink-900">Live operations</h2>
      <label className="text-sm text-ink-600">Branch{' '}
        <select className="rounded-md border border-ink-300 surface px-3 py-2" value={branchId} onChange={e => setBranchId(e.target.value)}>
          {branches.map(b => <option key={b.id} value={b.id}>{b.name}</option>)}
        </select>
      </label>
    </div>
    <LiveBranch key={branchId} branchId={branchId} salesChart={salesChart} />
  </section>;
}
function LiveBranch({branchId, salesChart}: {branchId:string; salesChart:ReactNode}) {
  const supabase = useMemo(() => createClient(), []);
  const [floor,setFloor]=useState<Floor[]>([]);
  const [items,setItems]=useState<Item[]>([]);
  const [bills,setBills]=useState<Bill[]>([]);
  const [loaded,setLoaded]=useState(false);
  const [error,setError]=useState<string|null>(null);
  const load=useCallback(async () => {
    const [f,i,b]=await Promise.all([
      supabase.from('v_floor_plan').select('table_id,label,zone,state,ordering_disabled,session_id,running_total_paise').eq('branch_id',branchId).order('label'),
      supabase.from('v_kitchen_queue').select('order_item_id,order_number,table_label,item_name_snapshot,quantity,status,age_minutes,minutes_overdue').eq('branch_id',branchId).order('placed_at',{ascending:false}).limit(30),
      supabase.from('v_recent_bills').select('invoice_id,status,balance_paise').eq('branch_id',branchId).in('status',['issued','partially_paid','reopened']),
    ]);
    if (f.error || i.error || b.error) {
      setError('Could not refresh all live data. Last successful snapshot is retained.');
      return;
    }
    setFloor((f.data ?? []) as Floor[]);setItems((i.data ?? []) as Item[]);setBills((b.data ?? []) as Bill[]);
    setLoaded(true);setError(null);
  },[supabase,branchId]);
  const refresh=useRefreshQueue(load);
  useEffect(() => { void refresh(); }, [refresh]);
  const {state:connection}=useRealtimeFeed({scope:'branch',scopeId:branchId,snapshotOnly:true,onRecover:refresh,onEvent:() => {void refresh();}});
  const overdue=items.filter(i=>Number(i.minutes_overdue)>0).length;
  const pending=bills.reduce((sum,b)=>sum+Number(b.balance_paise),0);
  return <div className="space-y-3">
    <div role="status" className="flex flex-wrap gap-3 text-sm text-ink-600">
      <span className={connection==='live'?'text-ok':'text-warn'}>{connection==='live'?'● Live connection':'○ '+connection}</span>
      <button type="button" className="btn-s border border-ink-300 rounded" onClick={() => void refresh()}>Refresh data</button>
      {loaded && <span>Branch snapshot · {floor.filter(t=>t.session_id).length} occupied · {floor.length} tables</span>}
    </div>
    {error && <p role="alert" className="text-sm text-err">{error}</p>}
    <div className="owner-dashboard-columns">
      {salesChart}
      <Card title="Live restaurant floor" action={<Link href={'/manager/layout?branch='+encodeURIComponent(branchId)} className="owner-action">Manage tables</Link>}>
        {!loaded ? <p className="text-sm text-ink-500">Loading tables…</p> : floor.length===0 ? <EmptyState title="No active tables" /> :
          <div className="owner-table-grid">{floor.map(t=><div className="owner-table-tile" key={t.table_id} data-state={t.ordering_disabled?'disabled':t.state}>
            <strong>{t.label}</strong><span className="text-xs">{t.ordering_disabled?'Ordering paused':t.state.replaceAll('_',' ')}</span>
            {t.session_id && <span className="text-xs"><Money paise={Number(t.running_total_paise ?? 0)} /></span>}
          </div>)}</div>}
      </Card>
    </div>
    <div className="owner-dashboard-columns">
      <Card title="Recent kitchen items" action={<Link href="/kitchen" className="owner-action">View kitchen</Link>}>
        {!loaded ? <p className="text-sm text-ink-500">Connecting to live data…</p> : items.length===0 ? <EmptyState title="No active kitchen items" /> :
          <ul className="divide-y divide-ink-200">{items.slice(0,6).map(item=><li key={item.order_item_id} className="flex flex-wrap items-center justify-between gap-2 py-3">
            <div><strong className="text-sm">#{item.order_number} · {item.item_name_snapshot} × {item.quantity}</strong><p className="text-xs text-ink-500">Table {item.table_label} · {item.age_minutes} min</p></div>
            <StatusPill status={item.status} />
          </li>)}</ul>}
      </Card>
    <Card title="Needs attention">
      {!loaded ? <span className="text-sm text-ink-500">Waiting for live snapshot</span> : <div className="owner-quick-links">
        <Link className="owner-action" href="/cashier">{bills.length} unpaid bills · <Money paise={pending} /></Link>
        <Link className="owner-action" href="/kitchen">{overdue} overdue items in view</Link>
        <Link className="owner-action" href="/inventory">Check low stock</Link>
        <Link className="owner-action" href="/owner#approvals">Owner approvals</Link>
      </div>}
    </Card>
    </div>
  </div>;
}

