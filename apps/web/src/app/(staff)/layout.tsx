import Link from 'next/link';
import { redirect } from 'next/navigation';
import { ROLE_HOME, type Permission } from '@tabletap/shared';
import { can, getStaffIdentity } from '@/lib/auth';
import { DutyToggle } from '@/components/duty-toggle';

type NavItem = { href: string; label: string; permission?: Permission; roles?: string[] };

/**
 * One nav, filtered by what this person may actually do.
 *
 * Module 10 asks that a dashboard show "only relevant responsibilities
 * instead of unnecessary notifications from unrelated tables"; the same
 * principle applies to navigation. A waiter has no reason to see a link to
 * payment verification.
 */
const NAV: NavItem[] = [
  { href: '/kitchen', label: 'Kitchen', permission: 'order.update_kitchen' },
  { href: '/waiter', label: 'Service', permission: 'order.mark_served' },
  { href: '/cashier', label: 'Billing', permission: 'bill.generate' },
  { href: '/manager', label: 'Floor', permission: 'table.transfer' },
  { href: '/menu', label: 'Menu', permission: 'menu.manage' },
  { href: '/staff', label: 'Staff', permission: 'staff.manage' },
  { href: '/diary', label: 'Bookings', permission: 'table.reserve' },
  { href: '/inventory', label: 'Stock', permission: 'inventory.manage' },
  { href: '/owner', label: 'Business', roles: ['owner'] },
  { href: '/settings', label: 'Settings', permission: 'config.payments' },
  { href: '/support', label: 'Help', },
];

export default async function StaffLayout({ children }: { children: React.ReactNode }) {
  const identity = await getStaffIdentity();

  if (!identity) {
    // Signed in to Supabase but not a staff member of any restaurant. That is
    // a real state — an invited user who has not been linked yet — and it
    // needs its own page rather than an empty dashboard.
    redirect('/login?reason=no_staff_record');
  }

  const items = NAV.filter(
    (n) =>
      (!n.permission || can(identity, n.permission)) &&
      (!n.roles || n.roles.includes(identity.role)),
  );

  const showsDuty = identity.role === 'waiter' || identity.role === 'kitchen' || identity.role === 'cashier';

  return (
    <div className="flex min-h-dvh flex-col">
      <header className="sticky top-0 z-20 border-b border-ink-200 bg-white/90 backdrop-blur">
        <div className="mx-auto flex max-w-7xl items-center gap-4 px-4 py-2.5">
          <Link href={ROLE_HOME[identity.role]} className="flex items-baseline gap-2">
            <span className="text-sm font-semibold tracking-tight text-ink-900">
              {identity.restaurantName || 'TableTap'}
            </span>
            {identity.branchName && (
              <span className="text-xs text-ink-500">{identity.branchName}</span>
            )}
          </Link>

          <nav className="flex items-center gap-1 overflow-x-auto">
            {items.map((item) => (
              <Link
                key={item.href}
                href={item.href}
                className="rounded-lg px-3 py-1.5 text-sm font-medium text-ink-600 transition hover:bg-ink-100 hover:text-ink-900"
              >
                {item.label}
              </Link>
            ))}
          </nav>

          <div className="ml-auto flex items-center gap-3">
            {/* The name was already here and already the only thing in the
                header about who you are, so it is where someone looks for
                their own account. A link rather than a menu: there is one
                thing on that page. */}
            <Link
              href="/account"
              className="hidden rounded-lg px-2 py-1 text-right transition-colors hover:bg-ink-50 sm:block"
              title="Your account"
            >
              <div className="text-sm font-medium text-ink-800">{identity.fullName}</div>
              <div className="text-xs capitalize text-ink-500">{identity.role}</div>
            </Link>
            {showsDuty && (
              <DutyToggle
                initialOnDuty={identity.isOnDuty}
                staffId={identity.staffId}
                branchId={identity.branchId}
              />
            )}
          </div>
        </div>
      </header>

      <main className="mx-auto w-full max-w-7xl flex-1 px-4 py-6">{children}</main>
    </div>
  );
}
