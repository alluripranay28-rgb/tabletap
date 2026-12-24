/**
 * A password a manager can read aloud across a noisy dining room and that is
 * still hard to guess.
 *
 * Two places need one: hiring somebody, and resetting a password for
 * somebody whose registered mailbox nobody opens. They must agree, because
 * the instruction a manager gives — "it's three words, say them back to me"
 * — is the same instruction either way.
 */
export function temporaryPassword(): string {
  const words = [
    'tandoor', 'masala', 'cardamom', 'jasmine', 'mango', 'saffron',
    'coriander', 'tamarind', 'pepper', 'ginger', 'almond', 'coconut',
  ];
  const pick = () => words[Math.floor(Math.random() * words.length)];
  const digits = String(Math.floor(Math.random() * 9000) + 1000);
  return `${pick()}-${pick()}-${digits}`;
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
