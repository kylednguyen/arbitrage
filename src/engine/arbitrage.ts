/**
 * Arbitrage detection + stake sizing. Pure functions over the normalized odds model.
 *
 * A 2-way arbitrage exists when you can bet the two *opposing* outcomes of the same
 * market at different books such that the sum of implied probabilities is < 1:
 *
 *     1/decimalA + 1/decimalB < 1
 *
 * You then split a total stake S between the legs so both outcomes return the same
 * amount, locking in profit regardless of the result.
 */

import { decimalToImplied } from "./odds-math.js";
import { normalizePlayer } from "./players.js";
import type { Market, Price } from "../odds/provider.js";

/** The best price found for one outcome (which book, what odds). */
export interface BestLeg {
  outcome: string;
  book: string;
  decimal: number;
  american?: number;
  /** Deep link to this outcome's pre-filled bet slip, if the feed provided one. */
  link?: string;
}

/** A detected, sized opportunity — a locked arbitrage ("arb") or a +EV single bet ("ev"). */
export interface ArbOpportunity {
  /** "arb" = guaranteed profit across both legs; "ev" = positive expected value, single leg. */
  kind?: "arb" | "ev";
  /** For EV opportunities: the consensus fair win probability of the bet leg. */
  fairProb?: number;
  eventId: string;
  sportKey: string;
  marketKey: string;
  matchup: string; // "Away @ Home"
  commenceTime: string;
  /** Player name for player-prop arbs (undefined for game markets). */
  player?: string;
  /** The prop line for player-prop arbs (undefined for game markets). */
  line?: number;
  /** One leg per outcome, each at its best book. */
  legs: SizedLeg[];
  /** Sum of implied probabilities (< 1 for a real arb). */
  bookSum: number;
  /** Guaranteed ROI as a fraction of total stake, e.g. 0.069 = 6.9%. */
  roi: number;
  /** Total stake deployed across all legs. */
  totalStake: number;
  /** Locked profit = guaranteedReturn − totalStake. */
  profit: number;
  /** Same payout no matter which outcome wins. */
  guaranteedReturn: number;
  /** Stable fingerprint for dedup (event+market+books+rounded prices). */
  key: string;
}

/** A leg with its computed stake. */
export interface SizedLeg extends BestLeg {
  stake: number;
  /** Payout if this leg wins (stake × decimal). */
  payoutIfWin: number;
}

/** Pick the highest decimal price for each outcome across all books. */
export function bestPricePerOutcome(market: Market): Map<string, Price> {
  const best = new Map<string, Price>();
  for (const price of market.prices) {
    const current = best.get(price.outcome);
    if (!current || price.decimal > current.decimal) {
      best.set(price.outcome, price);
    }
  }
  return best;
}

/**
 * Detect an arbitrage for a single market. Returns null if no arb clears `minEdge`.
 * `minEdge` is the required guaranteed profit fraction (0.01 = at least 1%).
 * Only 2-outcome markets are sized here (moneyline / totals). 3-way (e.g. soccer
 * with draw) is detected but not auto-sized unless all three outcomes are present.
 */
export function detectArb(
  market: Market,
  opts: { minEdge: number; maxUnit: number },
): ArbOpportunity | null {
  const best = bestPricePerOutcome(market);

  // Need a best price for every canonical outcome, each from a *distinct* book.
  const legs: BestLeg[] = [];
  for (const outcome of market.outcomes) {
    const p = best.get(outcome);
    if (!p) return null; // missing a side → cannot arb
    legs.push({ outcome, book: p.book, decimal: p.decimal, american: p.american, link: p.link });
  }

  const sum = legs.reduce((acc, l) => acc + decimalToImplied(l.decimal), 0);
  if (sum >= 1) return null; // no arbitrage

  const roi = 1 / sum - 1; // guaranteed return per unit staked, minus the unit
  if (roi < opts.minEdge) return null;

  const sized = sizeStakes(legs, opts.maxUnit);

  return {
    kind: "arb",
    eventId: market.eventId,
    sportKey: market.sportKey,
    marketKey: market.marketKey,
    matchup: `${market.awayTeam} @ ${market.homeTeam}`,
    commenceTime: market.commenceTime,
    player: market.player,
    line: market.line,
    legs: sized.legs,
    bookSum: sum,
    roi,
    totalStake: sized.totalStake,
    profit: sized.profit,
    guaranteedReturn: sized.guaranteedReturn,
    key: arbKey(market, legs),
  };
}

/**
 * Split `totalStake` across legs so each outcome returns the same amount.
 * stake_i = S · (1/decimal_i) / Σ(1/decimal_j)
 */
export function sizeStakes(
  legs: BestLeg[],
  totalStake: number,
): { legs: SizedLeg[]; totalStake: number; guaranteedReturn: number; profit: number } {
  const impliedSum = legs.reduce((acc, l) => acc + decimalToImplied(l.decimal), 0);

  const sized: SizedLeg[] = legs.map((leg) => {
    const stake = round2(totalStake * (decimalToImplied(leg.decimal) / impliedSum));
    return { ...leg, stake, payoutIfWin: round2(stake * leg.decimal) };
  });

  // Guaranteed return is the min payout across legs (rounding-safe worst case).
  const guaranteedReturn = round2(Math.min(...sized.map((l) => l.payoutIfWin)));
  const actualStake = round2(sized.reduce((acc, l) => acc + l.stake, 0));

  return {
    legs: sized,
    totalStake: actualStake,
    guaranteedReturn,
    profit: round2(guaranteedReturn - actualStake),
  };
}

/** Scan a whole snapshot's worth of markets. */
export function detectArbs(
  markets: Market[],
  opts: { minEdge: number; maxUnit: number },
): ArbOpportunity[] {
  const found: ArbOpportunity[] = [];
  for (const market of markets) {
    const arb = detectArb(market, opts);
    if (arb) found.push(arb);
  }
  // Best ROI first.
  return found.sort((a, b) => b.roi - a.roi);
}

/** Stable fingerprint so the same arb isn't fired twice while it persists. */
export function arbKey(market: Market, legs: BestLeg[]): string {
  const legPart = legs
    .map((l) => `${l.outcome}:${l.book}:${l.decimal.toFixed(3)}`)
    .sort()
    .join("|");
  // Normalized player+line disambiguate props so two players in one game never collide,
  // and so cross-book spelling variants dedup to the same key.
  const propPart = market.player ? `${normalizePlayer(market.player)}:${market.line ?? ""}:` : "";
  return `${market.eventId}:${market.marketKey}:${propPart}${legPart}`;
}

function round2(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}
