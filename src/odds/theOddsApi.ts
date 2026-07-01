/**
 * The Odds API (https://the-odds-api.com/) provider. Maps the v4 /odds response into
 * our normalized OddsSnapshot. One HTTP request per configured sport.
 *
 * Swap this out for an OddsJam / direct-book provider by implementing OddsProvider.
 */
import type { Market, OddsProvider, OddsSnapshot, Price } from "./provider.js";

const BASE = "https://api.the-odds-api.com/v4";

// ── Raw response shapes (only the fields we use) ───────────────────────────────
interface RawOutcome {
  name: string;
  price: number; // decimal (we request oddsFormat=decimal)
  point?: number;
}
interface RawMarket {
  key: string; // "h2h" | "spreads" | "totals"
  outcomes: RawOutcome[];
}
interface RawBookmaker {
  key: string; // "draftkings" | "fanduel" | ...
  title: string;
  markets: RawMarket[];
}
interface RawEvent {
  id: string;
  sport_key: string;
  commence_time: string;
  home_team: string;
  away_team: string;
  bookmakers: RawBookmaker[];
}

export interface TheOddsApiOptions {
  apiKey: string;
  sports: string[];
  regions: string[];
  markets: string[];
  /** Restrict to these book keys; empty = all. */
  books: string[];
}

export class TheOddsApiProvider implements OddsProvider {
  readonly name = "the-odds-api";
  private lastRemaining: string | null = null;

  constructor(private readonly opts: TheOddsApiOptions) {}

  /** Requests remaining in your monthly quota, from the last response headers. */
  get quotaRemaining(): string | null {
    return this.lastRemaining;
  }

  async fetchSnapshot(): Promise<OddsSnapshot> {
    const bookFilter = new Set(this.opts.books);
    const markets: Market[] = [];

    for (const sport of this.opts.sports) {
      const events = await this.fetchSport(sport);
      for (const ev of events) {
        markets.push(...this.eventToMarkets(ev, bookFilter));
      }
    }

    return { fetchedAt: Date.now(), markets };
  }

  private async fetchSport(sport: string): Promise<RawEvent[]> {
    const url = new URL(`${BASE}/sports/${sport}/odds`);
    url.searchParams.set("apiKey", this.opts.apiKey);
    url.searchParams.set("regions", this.opts.regions.join(","));
    url.searchParams.set("markets", this.opts.markets.join(","));
    url.searchParams.set("oddsFormat", "decimal");
    url.searchParams.set("dateFormat", "iso");

    const res = await fetch(url);
    // Track quota so the caller can slow down before getting throttled.
    this.lastRemaining = res.headers.get("x-requests-remaining");

    if (!res.ok) {
      const body = await res.text().catch(() => "");
      throw new Error(`The Odds API ${sport} → ${res.status} ${res.statusText}: ${body}`);
    }
    return (await res.json()) as RawEvent[];
  }

  /** One RawEvent can produce several markets (h2h, spreads, totals). */
  private eventToMarkets(ev: RawEvent, bookFilter: Set<string>): Market[] {
    // Group prices by market key.
    const byMarket = new Map<string, Price[]>();
    // Track canonical outcome ordering per market key.
    const outcomeOrder = new Map<string, string[]>();

    for (const bm of ev.bookmakers) {
      if (bookFilter.size > 0 && !bookFilter.has(bm.key)) continue;
      for (const mk of bm.markets) {
        const list = byMarket.get(mk.key) ?? [];
        for (const oc of mk.outcomes) {
          list.push({
            book: bm.key,
            outcome: oc.name,
            decimal: oc.price,
            point: oc.point,
          });
        }
        byMarket.set(mk.key, list);
        if (!outcomeOrder.has(mk.key)) {
          outcomeOrder.set(mk.key, mk.outcomes.map((o) => o.name));
        }
      }
    }

    const out: Market[] = [];
    for (const [marketKey, prices] of byMarket) {
      // Canonical outcomes: for h2h prefer [away, home]; else first-seen order.
      let outcomes = outcomeOrder.get(marketKey) ?? [];
      if (marketKey === "h2h") outcomes = [ev.away_team, ev.home_team];
      out.push({
        eventId: ev.id,
        sportKey: ev.sport_key,
        marketKey,
        homeTeam: ev.home_team,
        awayTeam: ev.away_team,
        commenceTime: ev.commence_time,
        outcomes: dedupe(outcomes),
        prices,
      });
    }
    return out;
  }
}

function dedupe(xs: string[]): string[] {
  return [...new Set(xs)];
}
