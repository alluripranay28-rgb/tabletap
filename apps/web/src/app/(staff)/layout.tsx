import Link from 'next/link';
import { themeFor } from '@tabletap/shared';
import { StaffNav } from '@/components/staff-nav';
import { InstallApp } from '@/components/install-app';
import { PushToggle } from '@/components/push-toggle';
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
  { href: '/offers', label: 'Offers', permission: 'marketing.send' },
  { href: '/reports', label: 'Reports', permission: 'reports.view' },
    { href: '/closing', label: 'Closing', permission: 'ops.manage_shift' },
    { href: '/attendance', label: 'Attendance', permission: 'staff.view_performance' },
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

  // Resolve the same way themeVars does — the restaurant's own colour wins,
  // otherwise the theme's — without taking the rest of the palette.
  const themeTokens = themeFor(identity.menuThemeKey).tokens;
  const actionColour = identity.brandPrimary || themeTokens.action;
  const accentColour = identity.brandAccent || themeTokens.accent;

  const showsDuty = identity.role === 'waiter' || identity.role === 'kitchen' || identity.role === 'cashier';

  return (
    // The owner picks these in Settings and, until now, only guests ever
    // saw them. Staff spend their whole shift in here; a tool that looks
    // like the restaurant is a tool that feels like the restaurant's.
    // Deliberately NOT `.themed`. The staff screens take the restaurant's
    // action and accent colours — so the floor is recognisably this
    // restaurant's — but not the theme's page palette.
    //
    // The guest theme can be dark, and a kitchen display is lit for a
    // twelve-hour service on a tablet bolted to a wall under kitchen
    // lighting. A dark page there is not the same decision as a dark page
    // on a guest's own phone for ten minutes, and it is not the owner's to
    // make for their staff from a menu-appearance screen.
    <div
      className="flex min-h-dvh flex-col"
      style={
        {
          '--action': actionColour,
          '--accent': accentColour,
          '--brand-primary': actionColour,
          '--brand-accent': accentColour,
        } as React.CSSProperties
      }
    >
      <header className="sticky top-0 z-20 border-b border-ink-200 surface/90 backdrop-blur">
        <div className="mx-auto flex max-w-7xl items-center gap-4 px-4 py-2.5">
          <Link href={ROLE_HOME[identity.role]} className="flex items-baseline gap-2">
            <span
              className="text-sm font-semibold tracking-tight"
              style={{ color: 'var(--action)' }}
            >
              {identity.restaurantName || 'TableTap'}
            </span>
            {identity.branchName && (
              <span className="text-xs text-ink-500">{identity.branchName}</span>
            )}
          </Link>

          <StaffNav items={items.map((i) => ({ href: i.href, label: i.label }))} />

          <div className="ml-auto flex items-center gap-3">
            {/* Per device, so it sits with the rest of "this browser, this
                person" rather than in settings, which is about the
                restaurant. It renders nothing where push is unavailable. */}
            <InstallApp />
          <PushToggle />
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
