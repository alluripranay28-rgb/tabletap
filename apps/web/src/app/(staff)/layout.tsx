import Link from 'next/link';
import './staff-mobile.css';
import './owner/desktop.css';
import { OwnerNav } from './owner/owner-nav';
import { themeFor } from '@tabletap/shared';
import { StaffNav } from '@/components/staff-nav';
import { InstallApp } from '@/components/install-app';
import { AccountCard } from '@/components/account-card';
import { redirect } from 'next/navigation';
import { ROLE_HOME, type Permission } from '@tabletap/shared';
import { can, getStaffIdentity } from '@/lib/auth';
import { StaffVoice } from '@/components/staff-voice';
import { NativePush } from '@/components/native-push';
import { DutyToggle } from '@/components/duty-toggle';

type NavItem = {
  href: string;
  label: string;
  permission?: Permission;
  /** Any one of these is enough. For a screen two jobs reach by different routes. */
  anyOf?: Permission[];
  roles?: string[];
};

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
  { href: '/cashier/history', label: 'Transactions', roles: ['owner','manager','cashier'], anyOf: ['bill.generate','reports.view'] },
  { href: '/manager', label: 'Floor', permission: 'table.transfer' },
  /* Tables had no nav entry at all — not on a phone and not on a desktop.
     The only way to the floor-plan editor, where tables are created, was a
     link buried inside the floor board, and the QR designer that gives
     those tables their codes sits in Settings behind a different
     permission again. An owner looking for "where do I add a table" had
     nowhere to look. */
  { href: '/manager/layout', label: 'Tables', permission: 'table.manage' },
  { href: '/menu', label: 'Menu', permission: 'menu.manage' },
  { href: '/staff', label: 'Staff', permission: 'staff.manage' },
  { href: '/diary', label: 'Bookings', permission: 'table.reserve' },
  { href: '/inventory', label: 'Stock', permission: 'inventory.manage' },
  { href: '/offers', label: 'Offers', permission: 'marketing.send' },
  { href: '/reports', label: 'Reports', permission: 'reports.view' },
    { href: '/closing', label: 'Closing', permission: 'ops.manage_shift' },
    { href: '/attendance', label: 'Attendance', permission: 'staff.view_performance' },
  { href: '/owner', label: 'Business', roles: ['owner'] },
  /* Settings holds both the payment configuration and the QR designer,
     which are gated separately inside it (config.payments and
     table.manage). Gating the link on payments alone hid the QR codes
     from everyone who could manage tables but not money. */
  { href: '/settings', label: 'Settings', anyOf: ['config.payments', 'table.manage', 'config.voice'] },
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
      (!n.anyOf || n.anyOf.some((p) => can(identity, p))) &&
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
      className={`staff-shell flex min-h-dvh flex-col ${identity.role === 'owner' ? 'owner-shell' : ''}`}
      style={
        {
          '--action': actionColour,
          '--accent': accentColour,
          '--brand-primary': actionColour,
          '--brand-accent': accentColour,
        } as React.CSSProperties
      }
    >
      <NativePush staffId={identity.staffId} />
      <header className="staff-header sticky top-0 z-20 border-b border-ink-200 surface/90 backdrop-blur">
        {/* Two rows on a phone, one on a desktop.
            The nav is a horizontal scroller, and as a flex item beside the
            restaurant name and the right-hand cluster it was being handed
            whatever was left — about a third of a 375px screen. Fifteen
            tabs then lived in a strip with no scrollbar, no fade and no
            arrows, so the later ones (Business, Settings, and now Tables)
            were simply not there as far as anyone could tell. Given the
            whole width, the same scroller works. */}
        <div className="staff-header-inner mx-auto flex max-w-7xl flex-wrap items-center gap-x-4 gap-y-1 px-4 py-2.5 md:flex-nowrap">
          <Link href={ROLE_HOME[identity.role]} className="staff-brand flex items-baseline gap-2">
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

          {/* order-last on a phone puts it on the second row, full width;
              from md it is back between the name and the account. */}
          <div className="staff-nav-slot order-last w-full min-w-0 md:order-none md:w-auto md:flex-1">
            <StaffNav homeHref={ROLE_HOME[identity.role]} items={items.map((i) => ({ href: i.href, label: i.label }))} />
          </div>

          <div className="staff-header-actions ml-auto flex items-center gap-3">
            {/* Per device, so it sits with the rest of "this browser, this
                person" rather than in settings, which is about the
                restaurant. It renders nothing where push is unavailable. */}
            <InstallApp />
            <StaffVoice key={identity.staffId} staffId={identity.staffId} role={identity.role} enabled={identity.soundEnabled} language={identity.soundLanguage} />
            {/* The name was already here and already the only thing in the
                header about who you are, so it is where someone looks for
                their own account. It opens a card over the screen rather
                than navigating: nothing behind it is worth losing to change
                a password. */}
            <AccountCard
              fullName={identity.fullName}
              role={identity.role}
              email={identity.email}
              staffId={identity.staffId}
              soundEnabled={identity.soundEnabled}
              soundLanguage={identity.soundLanguage}
              soundVolume={identity.soundVolume}
            />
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

      {identity.role === 'owner' ? (
        <div className="owner-workspace">
          <OwnerNav restaurantName={identity.restaurantName} branchName={identity.branchName}
            items={items.map((i) => ({ href: i.href, label: i.label }))} />
          <main className="staff-content owner-main w-full min-w-0 flex-1 px-4 py-6">{children}</main>
        </div>
      ) : (
        <main className="staff-content mx-auto w-full max-w-7xl flex-1 px-4 py-6">{children}</main>
      )}
    </div>
  );
}
