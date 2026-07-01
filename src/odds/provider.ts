/**
 * Normalized odds model. Every feed (The Odds API, OddsJam, direct) maps into these
 * types so the engine never sees a provider-specific shape.
 */

/** A single price for one outcome at one book. */
export interface Price {
  /** Book identifier, e.g. "draftkings". */
  book: string;
  /** Outcome name as the book labels it, e.g. team name or "Over". */
  outcome: string;
  /** Decimal odds (always > 1). */
  decimal: number;
  /** Original American odds if the feed provided them (for display). */
  american?: number;
  /** Point/line for spreads, totals & player props (undefined for moneyline). */
  point?: number;
  /** Deep link to this outcome's pre-filled bet slip (from includeLinks=true). */
  link?: string;
  /** Bookmaker source id for this outcome (from includeSids=true). */
  sid?: string;
}

/** One market (e.g. moneyline) for one game, with every book's prices. */
export interface Market {
  /** Provider event id — stable within a snapshot. */
  eventId: string;
  sportKey: string;
  /** Market type, e.g. "h2h" (moneyline), "spreads", "totals". */
  marketKey: string;
  homeTeam: string;
  awayTeam: string;
  /** Scheduled start; used to skip already-started games if desired. */
  commenceTime: string;
  /** The canonical two (or more) outcome names for this market. */
  outcomes: string[];
  /** All prices across all books for this market. */
  prices: Price[];
  /** Player name for player-prop markets (e.g. "LeBron James"); undefined otherwise. */
  player?: string;
  /** The prop line for player-prop markets (e.g. 25.5); undefined otherwise. */
  line?: number;
}

/** A point-in-time pull of many markets. */
export interface OddsSnapshot {
  fetchedAt: number;
  markets: Market[];
}

/** Pluggable odds feed. Swap implementations without touching the engine. */
export interface OddsProvider {
  readonly name: string;
  /** Fetch the current snapshot for the configured sports/markets/books. */
  fetchSnapshot(): Promise<OddsSnapshot>;
}
