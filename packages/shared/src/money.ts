/**
 * Money is paise everywhere — in the database, over the wire, and in state.
 * Rupees exist only at the moment of display. Nothing in this file returns a
 * float that is then used in further arithmetic.
 */

export type Paise = number;

/** Format for display. 164000 → "₹1,640.00" */
export function formatPaise(paise: Paise, opts: { symbol?: boolean; decimals?: boolean } = {}): string {
  const { symbol = true, decimals = true } = opts;
  const negative = paise < 0;
  const abs = Math.abs(Math.round(paise));
  const rupees = Math.floor(abs / 100);
  const fraction = abs % 100;

  // Indian digit grouping: last three, then pairs.
  const digits = String(rupees);
  const head = digits.length > 3 ? digits.slice(0, -3) : '';
  const tail = digits.slice(-3);
  const grouped = head
    ? head.replace(/\B(?=(\d{2})+(?!\d))/g, ',') + ',' + tail
    : tail;

  const body = decimals ? `${grouped}.${String(fraction).padStart(2, '0')}` : grouped;
  return `${negative ? '-' : ''}${symbol ? '₹' : ''}${body}`;
}

/** Parse a user-typed rupee amount into paise. Returns null if unparseable. */
export function parseRupeesToPaise(input: string): Paise | null {
  const cleaned = input.replace(/[₹,\s]/g, '');
  if (!/^-?\d*(\.\d{0,2})?$/.test(cleaned) || cleaned === '' || cleaned === '-') return null;
  const [whole, frac = ''] = cleaned.replace('-', '').split('.');
  const paise = Number(whole || 0) * 100 + Number(frac.padEnd(2, '0'));
  return cleaned.startsWith('-') ? -paise : paise;
}

/** Basis points applied to an amount, truncated the same way the database does. */
export function applyBasisPoints(amount: Paise, bp: number): Paise {
  return Math.trunc((amount * bp) / 10_000);
}

/**
 * Back out the tax from a tax-inclusive amount, matching
 * app.recalculate_invoice exactly. Any divergence here would make the
 * on-screen total disagree with the printed bill.
 */
export function taxFromInclusive(gross: Paise, rateBp: number): Paise {
  return Math.trunc((gross * rateBp) / (10_000 + rateBp));
}

export function taxOnExclusive(net: Paise, rateBp: number): Paise {
  return Math.trunc((net * rateBp) / 10_000);
}

/** Round a payable amount to the branch's chosen unit. */
export function roundPayable(amount: Paise, unitPaise: number): Paise {
  return Math.round(amount / unitPaise) * unitPaise;
}

export function formatBasisPoints(bp: number): string {
  return `${(bp / 100).toFixed(bp % 100 === 0 ? 0 : 2)}%`;
}
