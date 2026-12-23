'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';

/**
 * The staff navigation, with the current screen marked.
 *
 * It had no active state at all, which on a tablet mounted at the pass is
 * worse than it sounds: there is no address bar, no cursor and no browser
 * chrome, so the only way to know which screen you are on was to read the
 * content and infer it. The marker uses the restaurant's own accent, the
 * same colour the guest sees.
 */
export function StaffNav({ items }: { items: { href: string; label: string }[] }) {
  const pathname = usePathname();

  return (
    <nav className="flex items-center gap-1 overflow-x-auto">
      {items.map((item) => {
        // startsWith, so /menu stays marked on a sub-screen of itself.
        const active = pathname === item.href || pathname.startsWith(`${item.href}/`);
        return (
          <Link
            key={item.href}
            href={item.href}
            aria-current={active ? 'page' : undefined}
            className={`relative rounded-lg px-3 py-1.5 text-sm font-medium transition-colors
                        duration-150 ${
                          active
                            ? 'text-ink-900'
                            : 'text-ink-600 hover:bg-ink-100 hover:text-ink-900'
                        }`}
          >
            {item.label}
            {active && (
              <span
                aria-hidden
                className="absolute inset-x-2 bottom-0.5 h-0.5 rounded-full"
                style={{ background: 'var(--brand-accent)' }}
              />
            )}
          </Link>
        );
      })}
    </nav>
  );
}
