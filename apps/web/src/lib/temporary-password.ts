import { randomInt } from 'node:crypto';

/** Three readable groups, with 75 bits from a CSPRNG. No ambiguous 0/O/1/l.
 * Keep the existing staff handover flow; no dependency or paid service. */
const alphabet = '23456789abcdefghijkmnpqrstuvwxyz';
export function temporaryPassword(): string {
  return Array.from({ length: 3 }, () =>
    Array.from({ length: 5 }, () => alphabet[randomInt(alphabet.length)]).join('')
  ).join('-');
}

/**
 * Who may create or reset whom. A manager may hire a waiter, a cashier or
 * the kitchen; only an owner may make a manager; and nobody makes an owner
 * from inside the app, because the person who can do that can take the
 * business.
 */
export const RANK: Record<string, number> = {
  owner: 3,
  manager: 2,
  cashier: 1,
  kitchen: 1,
  waiter: 1,
};
