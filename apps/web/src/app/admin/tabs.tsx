'use client';

import { useState, type ReactNode } from 'react';

export type AdminTab = { key: string; label: string; content: ReactNode };

/**
 * The platform screen's sections, as tabs — the prototype's super admin
 * nav.
 *
 * Everything here used to sit on one page, so reaching the support tickets
 * meant scrolling past every restaurant, every plan, every release and the
 * whole voice library. These are not steps in one piece of work; they are
 * separate errands, and the one being run is the only one worth showing.
 *
 * Only the open tab is rendered, not hidden with CSS. Each of these panels
 * talks to the database when it mounts, and five that nobody is looking at
 * should not be doing that.
 */
export function AdminTabs({ tabs }: { tabs: AdminTab[] }) {
  const [open, setOpen] = useState(tabs[0]?.key ?? '');
  const current = tabs.find((t) => t.key === open) ?? tabs[0];

  return (
    <>
      <div
        role="tablist"
        aria-label="Platform sections"
        className="-mx-4 mt-4 flex gap-2 overflow-x-auto px-4 pb-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
      >
        {tabs.map((tab) => {
          const on = tab.key === current?.key;
          return (
            <button
              key={tab.key}
              type="button"
              role="tab"
              aria-selected={on}
              onClick={() => setOpen(tab.key)}
              className={`pressable shrink-0 rounded-full px-4 py-2 text-sm font-semibold ring-1 transition ${
                on ? 'ring-transparent' : 'surface text-ink-700 ring-ink-300'
              }`}
              style={on ? { background: 'var(--action)', color: 'var(--on-action)' } : undefined}
            >
              {tab.label}
            </button>
          );
        })}
      </div>

      <div className="mt-6">{current?.content}</div>
    </>
  );
}
