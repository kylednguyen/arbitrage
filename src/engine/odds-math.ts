/**
 * Pure odds conversions. No I/O, no side effects — this is the numerically
 * critical core and is exhaustively unit-tested.
 *
 * Conventions:
 *  - American odds: integer, e.g. +110 (underdog) or -150 (favorite). 0 is invalid.
 *  - Decimal odds: total return per 1 unit staked, e.g. 2.10 means stake 1 → get 2.10
 *    back (1.10 profit). Always > 1.
 *  - Implied probability: 1 / decimal, in (0, 1). Sums to > 1 across a market when the
 *    book holds a margin ("vig"); < 1 across books is the arbitrage signal.
 */

/** Convert American odds to decimal odds. */
export function americanToDecimal(american: number): number {
  if (!Number.isFinite(american) || american === 0) {
    throw new Error(`Invalid American odds: ${american}`);
  }
  return american > 0 ? american / 100 + 1 : 100 / Math.abs(american) + 1;
}

/** Convert decimal odds to American odds (rounded to the nearest integer). */
export function decimalToAmerican(decimal: number): number {
  if (!Number.isFinite(decimal) || decimal <= 1) {
    throw new Error(`Invalid decimal odds: ${decimal}`);
  }
  return decimal >= 2
    ? Math.round((decimal - 1) * 100)
    : Math.round(-100 / (decimal - 1));
}

/** Implied probability of a decimal price, in (0, 1). */
export function decimalToImplied(decimal: number): number {
  if (!Number.isFinite(decimal) || decimal <= 1) {
    throw new Error(`Invalid decimal odds: ${decimal}`);
  }
  return 1 / decimal;
}

/** Implied probability of an American price. */
export function americanToImplied(american: number): number {
  return decimalToImplied(americanToDecimal(american));
}

/**
 * Total implied probability ("book sum") across a set of decimal prices — one per
 * mutually-exclusive, collectively-exhaustive outcome. < 1 ⇒ arbitrage exists.
 */
export function bookSum(decimals: number[]): number {
  if (decimals.length === 0) throw new Error("bookSum requires at least one price");
  return decimals.reduce((acc, d) => acc + decimalToImplied(d), 0);
}
