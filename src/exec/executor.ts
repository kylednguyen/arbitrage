/**
 * Executor abstraction. The engine decides WHAT to bet; an Executor decides HOW to
 * place it. Swap implementations (dry-run vs real placement) without touching the
 * detection pipeline.
 */
import type { SizedLeg } from "../engine/arbitrage.js";

export interface BetRequest {
  arbKey: string;
  eventId: string;
  sportKey: string;
  marketKey: string;
  matchup: string;
  leg: SizedLeg;
  /** Reject the fill if the live slip price drifts worse than this fraction. */
  priceTolerance: number;
}

export interface BetResult {
  ok: boolean;
  /** Price actually available at placement time (decimal). */
  filledDecimal?: number;
  /** Stake actually placed (may differ from requested on partial fills). */
  filledStake?: number;
  /** Human-readable outcome / error. */
  message: string;
  /** Path to a receipt/screenshot if the executor produced one. */
  receipt?: string;
  /**
   * True when this executor only STAGED the bet for a human to confirm (e.g. surfaced a
   * deep link). Nothing is at risk yet, so the loop records it as "staged" rather than
   * "placed" and skips the exposure logic.
   */
  manual?: boolean;
  /** The deep link presented to the human, if any. */
  link?: string;
}

export interface Executor {
  readonly kind: string;
  /** Place one leg. Must be safe to call concurrently for different legs. */
  placeLeg(req: BetRequest): Promise<BetResult>;
  /** Optional cleanup (close browser, etc.). */
  close?(): Promise<void>;
}
