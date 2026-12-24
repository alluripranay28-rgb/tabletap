'use client';

import { useCallback, useSyncExternalStore } from 'react';

/**
 * Light, dark, or whatever the device says — the reference's own three
 * states, written as data-theme on <html>.
 *
 * Deliberately not stored in the database. This is a property of the
 * device, not of the person: the same cashier signs in on the counter
 * tablet in a bright room and on their own phone in a dark one, and a
 * choice that followed the account would be wrong on one of them.
 */
export const THEME_KEY = 'tabletap-colour-scheme';

type Choice = 'system' | 'light' | 'dark';

const CHOICES: Array<[Choice, string]> = [
  ['system', 'Match device'],
  ['light', 'Light'],
  ['dark', 'Dark'],
];

/* localStorage is a store outside React, so it is read as one. Reading it
   while rendering would make the server and the browser disagree about
   the markup; reading it in an effect and calling setState is a second
   render for something known before the first. useSyncExternalStore is
   the one shape that is neither. */
const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
  listeners.add(listener);
  // 'storage' fires in the app's other tabs, so a cook who changes this
  // on one tab sees the other follow.
  window.addEventListener('storage', listener);
  return () => {
    listeners.delete(listener);
    window.removeEventListener('storage', listener);
  };
}

function getSnapshot(): Choice {
  const saved = localStorage.getItem(THEME_KEY);
  return saved === 'light' || saved === 'dark' ? saved : 'system';
}

/** On the server nobody has said anything yet, so: the device's own answer. */
const getServerSnapshot = (): Choice => 'system';

export function AppearanceChoice() {
  const choice = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);

  const pick = useCallback((next: Choice) => {
    const root = document.documentElement;
    if (next === 'system') {
      localStorage.removeItem(THEME_KEY);
      root.removeAttribute('data-theme');
    } else {
      localStorage.setItem(THEME_KEY, next);
      root.setAttribute('data-theme', next);
    }
    for (const listener of listeners) listener();
  }, []);

  return (
    <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="Appearance">
      {CHOICES.map(([value, label]) => {
        const on = value === choice;
        return (
          <button
            key={value}
            type="button"
            role="radio"
            aria-checked={on}
            onClick={() => pick(value)}
            className={`pressable rounded-full px-4 text-sm font-semibold ring-1 transition ${
              on ? 'ring-transparent' : 'surface text-ink-700 ring-ink-300'
            }`}
            style={on ? { background: 'var(--action)', color: 'var(--on-action)' } : undefined}
          >
            {label}
          </button>
        );
      })}
    </div>
  );
}
