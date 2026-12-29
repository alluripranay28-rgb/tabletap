'use client';
import { useState } from 'react';
import { Card, EmptyState, Money } from '@/components/ui';
import type { CashierBranch } from './types';
import type { DeskTile } from './desk-data';

export function DeskFloor({tiles, branches, selected, onSelect, error}: {
  tiles: DeskTile[]; branches: CashierBranch[]; selected: string | null; onSelect: (key: string | null) => void; error: string | null;
}) {
  const [filter,setFilter] = useState<'all'|'due'|'dining'|'free'|'other'>('all');
  const visible = filter==='all' ? tiles : tiles.filter(t=>t.status===filter);
  return <Card title="Live floor" action={<button type="button" className="cashier-desk-button" onClick={()=>onSelect(null)}>All billing tasks</button>}>
    <div className="cashier-floor-filters">
      {([['all','All'],['due','Bill due'],['dining','Dining'],['free','Free'],['other','Other']] as const).map(([key,label])=>
        <button type="button" key={key} aria-pressed={filter===key} className="cashier-desk-button" onClick={()=>setFilter(key)}>{label}</button>)}
    </div>
    {error&&<p role="alert" className="text-sm text-err mb-2">{error}</p>}
    {!visible.length?<EmptyState title="No matching tables"/>:<div className="cashier-floor-grid">
      {visible.map(t=><button type="button" key={t.key} className="cashier-floor-tile" data-state={t.status} aria-pressed={selected===t.key} onClick={()=>onSelect(t.key)}>
        <strong>{t.label}</strong>
        {branches.length>1&&t.branchId&&<small>{branches.find(b=>b.id===t.branchId)?.name}</small>}
        {t.zone&&<small>{t.zone}</small>}
        <span className="text-xs capitalize">{t.stateLabel}</span>
        {t.sessionId&&<Money paise={t.amount}/>}
      </button>)}
    </div>}
  </Card>;
}
