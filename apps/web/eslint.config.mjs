import coreWebVitals from 'eslint-config-next/core-web-vitals';
import typescript from 'eslint-config-next/typescript';

/**
 * `npm run lint` existed before this file did and had nothing to read.
 *
 * The rule that earns its keep here is react-hooks/exhaustive-deps: several
 * components hold a cursor or an idempotency key across renders, and a wrong
 * dependency array in one of those is a duplicate order, not a cosmetic
 * warning. eslint-config-next 16 ships flat configs directly, so no
 * FlatCompat bridge is involved.
 */
const config = [
  { ignores: ['.next/**', 'next-env.d.ts'] },
  ...coreWebVitals,
  ...typescript,
];

export default config;
