'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';

type NavItem = { href: string; label: string };

/** Use the same permission-filtered links on every screen. */
export function StaffNav({ items, homeHref }: { items: NavItem[]; homeHref?: string }) {
  const pathname = usePathname();
  const activeHref = items.filter(item => pathname === item.href || pathname.startsWith(item.href + '/'))
    .sort((a, b) => b.href.length - a.href.length)[0]?.href;
  const home = items.find(item => item.href === homeHref);
  const ordered = home ? [home, ...items.filter(item => item.href !== homeHref)] : items;
  const primary = ordered.slice(0, 2);
  const more = ordered.slice(2);
  const moreActive = more.find(item => item.href === activeHref);

  function mobileLink(item: NavItem, closeMenu = false) {
    const active = item.href === activeHref;
    return (
      <Link key={item.href} href={item.href} aria-current={active ? 'page' : undefined}
        className={`staff-mobile-tab ${active ? 'staff-mobile-tab-active' : ''}`}
        onClick={closeMenu ? event => event.currentTarget.closest('details')?.removeAttribute('open') : undefined}>
        {item.label}
      </Link>
    );
  }

  return (
    <>
      <nav aria-label="Staff navigation" className="staff-nav-desktop flex items-center gap-1 overflow-x-auto">
        {items.map(item => {
          const active = item.href === activeHref;
          return (
            <Link key={item.href} href={item.href} aria-current={active ? 'page' : undefined}
              className={`relative shrink-0 whitespace-nowrap rounded-lg px-3 py-1.5 text-sm font-medium transition-colors duration-150 ${active ? 'text-ink-900' : 'text-ink-600 hover:bg-ink-100 hover:text-ink-900'}`}>
              {item.label}
              {active && <span aria-hidden className="absolute inset-x-2 bottom-0.5 h-0.5 rounded-full" style={{ background: 'var(--accent)' }} />}
            </Link>
          );
        })}
      </nav>
      <nav aria-label="Staff navigation" className="staff-nav-mobile">
        {primary.map(item => mobileLink(item))}
        {more.length > 0 && (
          <details key={pathname} className="staff-nav-more" onKeyDown={event => {
            if (event.key === 'Escape') {
              event.currentTarget.removeAttribute('open');
              event.currentTarget.querySelector('summary')?.focus();
            }
          }}>
            <summary className={`staff-mobile-tab ${moreActive ? 'staff-mobile-tab-active' : ''}`} aria-label={moreActive ? 'More pages, current page: ' + moreActive.label : 'More pages'}>
              <span>{moreActive?.label ?? 'More'}</span><span aria-hidden>▾</span>
            </summary>
            <div className="staff-nav-menu surface">
              {more.map(item => mobileLink(item, true))}
            </div>
          </details>
        )}
      </nav>
    </>
  );
}
