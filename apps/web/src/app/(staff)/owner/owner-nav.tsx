'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';

type Item = { href: string; label: string };

const GROUPS: Array<{ title: string; links: Array<[string, string, string]> }> = [
  { title: 'Overview', links: [['/owner', 'Overview', '▦']] },
  { title: 'Restaurant operations', links: [
    ['/kitchen', 'Live orders / kitchen', '▤'], ['/waiter', 'Service', '♙'],
    ['/manager', 'Live floor', '▦'], ['/manager/layout', 'Tables & QR', '▦'],
    ['/menu', 'Menu', '☷'], ['/staff', 'Staff', '♙'], ['/cashier', 'Billing & POS', '₹'],
    ['/diary', 'Bookings', '◷'], ['/inventory', 'Inventory & expenses', '□'],
  ] },
  { title: 'Business', links: [
    ['/cashier/history', 'Transaction history', '₹'], ['/reports', 'Analytics', '↗'], ['/closing', 'Day closing', '✓'],
    ['/attendance', 'Attendance', '◷'], ['/offers', 'Offers', '☆'],
    ['/settings', 'Settings & reviews', '⚙'], ['/support', 'Help', '?'],
  ] },
];

export function OwnerNav({ items, restaurantName, branchName }: {
  items: Item[]; restaurantName: string; branchName: string | null;
}) {
  const pathname = usePathname();
  const allowed = new Set(items.map((item) => item.href));
  const active = items.filter(({ href }) => pathname === href || pathname.startsWith(href + '/'))
    .sort((a, b) => b.href.length - a.href.length)[0]?.href;
  const known = new Set(GROUPS.flatMap((group) => group.links.map(([href]) => href)));
  return <aside className="owner-sidebar" aria-label="Owner navigation">
    <Link href="/owner" className="owner-logo"><span aria-hidden>T</span>TableTap</Link>
    <div className="owner-restaurant"><strong>{restaurantName || 'TableTap'}</strong><small>{branchName || 'All branches'} · Owner</small></div>
    {GROUPS.map((group) => {
      const visible = group.links.filter(([href]) => allowed.has(href));
      return visible.length > 0 && <nav key={group.title} aria-label={group.title}>
        <p className="owner-group-label">{group.title}</p>
        {visible.map(([href, label, icon]) => <Link key={href} href={href} aria-current={active === href ? 'page' : undefined}
          className={'owner-nav-link' + (active === href ? ' is-active' : '')}><span aria-hidden>{icon}</span>{label}</Link>)}
      </nav>;
    })}
    {items.filter(({href}) => !known.has(href)).map(({href,label}) => <Link key={href} href={href} className="owner-nav-link">{label}</Link>)}
  </aside>;
}
