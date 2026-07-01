/**
 * +EV (positive expected value) detection. Unlike arbitrage — which needs a locked
 * price on BOTH sides across two books — EV flags a SINGLE bet whose price is better than
 * the market's fair value. Prop arbs are rare; +EV outliers are far more common.
 *
 * Method (no-vig consensus):
 *  1. For each book that prices BOTH sides of a market, de-vig its two prices into fair
 *     probabilities that sum to 1.
 *  2. The "fair" probability of an outcome = the average de-vigged probability across the
 *     OTHER books (exclude the book being evaluated so it isn't compared against itself).
 *  3. A book's price on that outcome is +EV when  fairProb × decimal − 1 ≥ minEv.
 *
 * Pure, unit-tested. Returns single-leg ArbOpportunity records with kind:"ev" so they
 * reuse the same guardrails / executor / storage path as arbitrage.
 */
import { decimalToImplied } from "./odds-math.js";
import { sizeStakes, arbKey, type ArbOpportunity, type BestLeg } from "./arbitrage.js";
import type { Market, Price } from "../odds/provider.js";

/** De-vig one book's prices for a 2-outcome market → fair prob per outcome (sum = 1). */
export function devig(overDecimal: number, underDecimal: number): { over: number; under: number } {
  const po = decimalToImplied(overDecimal);
  const pu = decimalToImplied(underDecimal);
  const s = po + pu;
  return { over: po / s, under: pu / s };
}

interface BookSides {
  book: string;
  // decimal price + link per outcome name
  prices: Map<string, Price>;
}

/** Group a market's prices by book, keeping books that quote BOTH outcomes. */
function twoSidedBooks(market: Market): BookSides[] {
  const byBook = new Map<string, Map<string, Price>>();
  for (const p of market.prices) {
    const m = byBook.get(p.book) ?? new Map<string, Price>();
    // keep the best decimal per (book, outcome)
    const cur = m.get(p.outcome);
    if (!cur || p.decimal > cur.decimal) m.set(p.outcome, p);
    byBook.set(p.book, m);
  }
  const out: BookSides[] = [];
  for (const [book, prices] of byBook) {
    if (market.outcomes.every((o) => prices.has(o))) out.push({ book, prices });
  }
  return out;
}

/**
 * Detect +EV bets in a single 2-outcome market. Needs ≥2 two-sided books (one to price,
 * ≥1 other to form the consensus). Returns one opportunity per (book, outcome) that
 * clears `minEv`, best EV first.
 */
export function detectEVForMarket(
  market: Market,
  opts: { minEv: number; maxUnit: number },
): ArbOpportunity[] {
  if (market.outcomes.length !== 2) return [];
  const books = twoSidedBooks(market);
  if (books.length < 2) return [];

  const [oA, oB] = market.outcomes as [string, string];

  // De-vig each book once.
  const fairByBook = new Map<string, { [k: string]: number }>();
  for (const b of books) {
    const dA = b.prices.get(oA)!.decimal;
    const dB = b.prices.get(oB)!.decimal;
    const f = devig(dA, dB);
    fairByBook.set(b.book, { [oA]: f.over, [oB]: f.under });
  }

  const out: ArbOpportunity[] = [];
  for (const cand of books) {
    for (const outcome of [oA, oB]) {
      // Consensus fair prob = mean of the OTHER books' de-vigged prob for this outcome.
      const others = books.filter((b) => b.book !== cand.book);
      if (others.length === 0) continue;
      const fairProb =
        others.reduce((acc, b) => acc + fairByBook.get(b.book)![outcome]!, 0) / others.length;

      const price = cand.prices.get(outcome)!;
      const ev = fairProb * price.decimal - 1; // expected profit per unit staked
      if (ev < opts.minEv) continue;

      const leg: BestLeg = {
        outcome,
        book: cand.book,
        decimal: price.decimal,
        american: price.american,
        link: price.link,
      };
      const sized = sizeStakes([leg], opts.maxUnit);
      out.push({
        kind: "ev",
        fairProb,
        eventId: market.eventId,
        sportKey: market.sportKey,
        marketKey: market.marketKey,
        matchup: `${market.awayTeam} @ ${market.homeTeam}`,
        commenceTime: market.commenceTime,
        player: market.player,
        line: market.line,
        legs: sized.legs,
        bookSum: fairProb, // for EV, expose the fair prob here
        roi: ev, // EXPECTED (not guaranteed) return per unit
        totalStake: sized.totalStake,
        profit: round2(ev * sized.totalStake), // expected profit
        guaranteedReturn: 0, // not guaranteed for EV
        key: `${arbKey(market, [leg])}:ev`,
      });
    }
  }
  return out.sort((a, b) => b.roi - a.roi);
}

/** Scan many markets for +EV single bets. */
export function detectEV(
  markets: Market[],
  opts: { minEv: number; maxUnit: number },
): ArbOpportunity[] {
  const found: ArbOpportunity[] = [];
  for (const m of markets) found.push(...detectEVForMarket(m, opts));
  return found.sort((a, b) => b.roi - a.roi);
}

function round2(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}
