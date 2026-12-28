'use client';

import { useState } from 'react';
import { Sheet } from '@/components/sheet';
import { AppearanceChoice } from '@/components/appearance';
import { ChangePasswordForm } from '@/app/account/form';
import { SoundSettings } from '@/app/account/sound';
import { SignOut } from '@/app/account/sign-out';
import { PushToggle } from '@/components/push-toggle';

/**
 * Your own account, without leaving the screen you are on.
 *
 * It used to be a link to /account. That meant a cashier halfway through a
 * split bill, or a cook watching a queue, lost the screen in front of them
 * to change a password, and then had to find their way back. Nothing on
 * that page is worth a navigation: it is three switches and a sign-out.
 *
 * The pieces are the page's own components, not copies, so there is one
 * password form and one sound switch in the codebase. /account is still
 * there and still works — a platform administrator has no staff header to
 * open this from, and a bookmark should not break.
 *
 * The page chrome those components carry (top borders, big top margins,
 * which is right on a long page) is flattened here rather than made
 * conditional with a prop, so neither component has to know where it is.
 */
type Tab = 'password' | 'alerts' | 'appearance';

const TABS: Array<[Tab, string]> = [
  ['password', 'Password'],
  ['alerts', 'Alerts'],
  ['appearance', 'Appearance'],
];

export function AccountCard({
  fullName,
  role,
  email,
  staffId,
  soundEnabled,
  soundLanguage,
  soundVolume,
}: {
  fullName: string;
  role: string;
  email: string;
  staffId: string;
  soundEnabled: boolean;
  soundLanguage: string;
  soundVolume: number;
}) {
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<Tab>('password');

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        /* Always shown now. As a link it was hidden below 640px, which
           meant a waiter on a phone — the person most likely to be on one —
           had no way to reach their own account at all, short of typing the
           URL. A card costs nothing to open from a narrow header; only the
           role line drops, because the name is the part that identifies
           whose account this is. */
        className="staff-account-trigger min-w-0 rounded-lg px-2 py-1 text-right transition-colors hover:bg-ink-50"
        title="Your account"
        aria-label={`Your account, ${fullName}`}
        aria-haspopup="dialog"
      >
        <div className="staff-account-name text-sm font-medium text-ink-800">{fullName}</div>
        <div className="hidden text-xs capitalize text-ink-500 sm:block">{role}</div>
      </button>

      {open && (
        <Sheet
          title="Your account"
          onClose={() => setOpen(false)}
          action={<SignOut />}
        >
          <p className="-mt-1 text-sm text-ink-500">{email}</p>

          <div role="tablist" aria-label="Your account" className="flex gap-2">
            {TABS.map(([key, label]) => {
              const on = key === tab;
              return (
                <button
                  key={key}
                  type="button"
                  role="tab"
                  aria-selected={on}
                  onClick={() => setTab(key)}
                  className={`btn-s flex-1 rounded-full text-xs font-semibold ring-1 transition ${
                    on ? 'ring-transparent' : 'surface text-ink-700 ring-ink-300'
                  }`}
                  style={on ? { background: 'var(--action)', color: 'var(--on-action)' } : undefined}
                >
                  {label}
                </button>
              );
            })}
          </div>

          <div className="[&_section]:mt-0 [&_section]:rounded-none [&_section]:border-0 [&_section]:p-0 [&_section]:pt-0">
            {tab === 'password' && <ChangePasswordForm email={email} />}
            {tab === 'alerts' && (
              <div className="grid gap-4">
                {/* Both kinds of alert in one place. The push switch used to
                    sit in the header, where it said "Alerts blocked" at
                    everyone all day and could not say anything more. Here
                    it has room to explain itself, next to the other switch
                    that decides whether this device tells you things. */}
                <PushToggle />
                <SoundSettings staffId={staffId} enabled={soundEnabled} language={soundLanguage} volume={soundVolume} />
              </div>
            )}
            {tab === 'appearance' && (
              <div>
                <p className="mb-3 text-sm text-ink-500">
                  For this device. The guest menu always keeps the restaurant&rsquo;s own colours.
                </p>
                <AppearanceChoice />
              </div>
            )}
          </div>
        </Sheet>
      )}
    </>
  );
}
