/**
 * The Odds API PLAYER-PROPS provider. Props are served ONLY by the per-event endpoint
 * GET /v4/sports/{sport}/events/{eventId}/odds — the featured /odds endpoint does not
 * return props. Credit cost is (unique markets returned) × (regions) charged PER GAME,
 * so this provider is far more quota-hungry than the featured one; bound it with
 * maxEvents and a modest market list.
 *
 * A single API prop market (e.g. player_points) contains one Over/Under pair PER PLAYER.
 * We split that into logical 2-outcome markets keyed by (marketKey, player, line) so the
 * arbitrage engine can compare the best Over across books vs the best Under across books
 * at the SAME line. Different lines (25.5 vs 26.5) are a "middle", not a locked arb, and
 * are intentionally not paired here.
 *
 * includeLinks=true attaches a pre-filled bet-slip deep link to each outcome, which the
 * link executor surfaces for semi-automatic (human-confirmed) placement.
 */
import type { Market, OddsProvider, OddsSnapshot, Price } from "./provider.js";
import { decimalToAmerican } from "../engine/odds-math.js";
import { normalizePlayer } from "../engine/players.js";

const BASE = "https://api.the-odds-api.com/v4";

interface RawOutcome {
  name: string; // "Over" | "Under" | "Yes" | "No"
  price: number; // decimal
  point?: number; // the line
  description?: string; // player name for props
  link?: string; // betslip deep link (includeLinks)
  sid?: string; // source id (includeSids)
}
interface RawMarket {
  key: string; // e.g. "player_points"
  outcomes: RawOutcome[];
}
interface RawBookmaker {
  key: string;
  markets: RawMarket[];
}
interface RawEventOdds {
  id: string;
  sport_key: string;
  commence_time: string;
  home_team: string;
  away_team: string;
  bookmakers: RawBookmaker[];
}
interface RawEventListItem {
  id: string;
  commence_time: string;
  home_team: string;
  away_team: string;
}

export interface PropsProviderOptions {
  apiKey: string;
  sports: string[];
  regions: string[];
  /** Player-prop market keys, e.g. ["player_points","player_rebounds","player_assists"]. */
  markets: string[];
  /** Restrict to these book keys; empty = all. */
  books: string[];
  /** Cap events pulled per poll to control credit spend (0 = all). */
  maxEvents: number;
}

export class TheOddsApiPropsProvider implements OddsProvider {
  readonly name = "the-odds-api-props";
  private lastRemaining: string | null = null;

  constructor(private readonly opts: PropsProviderOptions) {}

  get quotaRemaining(): string | null {
    return this.lastRemaining;
  }

  async fetchSnapshot(): Promise<OddsSnapshot> {
    const bookFilter = new Set(this.opts.books);
    const markets: Market[] = [];

    for (const sport of this.opts.sports) {
      const events = await this.listEvents(sport); // FREE endpoint
      const slice = this.opts.maxEvents > 0 ? events.slice(0, this.opts.maxEvents) : events;
      for (const ev of slice) {
        const odds = await this.eventOdds(sport, ev.id); // billed per event
        markets.push(...eventToPropMarkets(odds, bookFilter));
      }
    }
    return { fetchedAt: Date.now(), markets };
  }

  /** GET /sports/{sport}/events — free, does not count against quota. */
  private async listEvents(sport: string): Promise<RawEventListItem[]> {
    const url = new URL(`${BASE}/sports/${sport}/events`);
    url.searchParams.set("apiKey", this.opts.apiKey);
    url.searchParams.set("dateFormat", "iso");
    const res = await fetch(url);
    if (!res.ok) {
      const body = await res.text().catch(() => "");
      throw new Error(`events ${sport} → ${res.status} ${res.statusText}: ${body}`);
    }
    return (await res.json()) as RawEventListItem[];
  }

  /** GET /sports/{sport}/events/{id}/odds — billed markets×regions for THIS game. */
  private async eventOdds(sport: string, eventId: string): Promise<RawEventOdds> {
    const url = new URL(`${BASE}/sports/${sport}/events/${eventId}/odds`);
    url.searchParams.set("apiKey", this.opts.apiKey);
    url.searchParams.set("regions", this.opts.regions.join(","));
    url.searchParams.set("markets", this.opts.markets.join(","));
    url.searchParams.set("oddsFormat", "decimal");
    url.searchParams.set("dateFormat", "iso");
    url.searchParams.set("includeLinks", "true");
    url.searchParams.set("includeSids", "true");

    const res = await fetch(url);
    this.lastRemaining = res.headers.get("x-requests-remaining");
    if (!res.ok) {
      const body = await res.text().catch(() => "");
      throw new Error(`event odds ${eventId} → ${res.status} ${res.statusText}: ${body}`);
    }
    return (await res.json()) as RawEventOdds;
  }
}

/**
 * Pure mapping: one raw event's odds → logical 2-outcome prop markets grouped by
 * (marketKey, player, line). Exported for unit testing without any network.
 */
export function eventToPropMarkets(ev: RawEventOdds, bookFilter: Set<string>): Market[] {
  // group key → accumulating prices + outcome-name order. Grouping is keyed on the
  // NORMALIZED player so cross-book spelling variants merge; a deterministic display
  // name (lexicographically smallest raw form) keeps the arb key stable across polls.
  const groups = new Map<string, { prices: Price[]; names: string[]; marketKey: string; player: string; line: number | undefined }>();

  for (const bm of ev.bookmakers ?? []) {
    if (bookFilter.size > 0 && !bookFilter.has(bm.key)) continue;
    for (const mk of bm.markets ?? []) {
      for (const oc of mk.outcomes ?? []) {
        const rawPlayer = oc.description ?? "";
        const normPlayer = normalizePlayer(rawPlayer);
        const line = oc.point;
        const gkey = `${mk.key}::${normPlayer}::${line ?? ""}`;
        const g =
          groups.get(gkey) ??
          { prices: [], names: [], marketKey: mk.key, player: rawPlayer, line };
        // Keep a stable display name (smallest raw spelling seen).
        if (rawPlayer && (!g.player || rawPlayer < g.player)) g.player = rawPlayer;
        g.prices.push({
          book: bm.key,
          outcome: oc.name,
          decimal: oc.price,
          american: safeAmerican(oc.price),
          point: oc.point,
          link: oc.link,
          sid: oc.sid,
        });
        if (!g.names.includes(oc.name)) g.names.push(oc.name);
        groups.set(gkey, g);
      }
    }
  }

  const out: Market[] = [];
  for (const g of groups.values()) {
    // Only two-outcome props are arb-able as a pair (Over/Under, Yes/No).
    if (g.names.length !== 2) continue;
    out.push({
      eventId: ev.id,
      sportKey: ev.sport_key,
      marketKey: g.marketKey,
      homeTeam: ev.home_team,
      awayTeam: ev.away_team,
      commenceTime: ev.commence_time,
      outcomes: orderOutcomes(g.names),
      prices: g.prices,
      player: g.player || undefined,
      line: g.line,
    });
  }
  return out;
}

/** Put Over/Yes first for stable, readable ordering. */
function orderOutcomes(names: string[]): string[] {
  const rank = (n: string) => (/^(over|yes)$/i.test(n) ? 0 : 1);
  return [...names].sort((a, b) => rank(a) - rank(b));
}

function safeAmerican(decimal: number): number | undefined {
  try {
    return decimalToAmerican(decimal);
  } catch {
    return undefined;
  }
}
