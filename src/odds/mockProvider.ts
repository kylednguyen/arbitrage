/**
 * Offline mock feed for demos and Phase-4 validation. Emits a synthetic snapshot with
 * one clear +110/+120 arbitrage and one normal (no-arb) market, so you can watch the
 * full pipeline run with EXECUTOR=dry-run and no API key. Enable with MOCK_ODDS=1.
 */
import { americanToDecimal } from "../engine/odds-math.js";
import type { OddsProvider, OddsSnapshot, Market } from "./provider.js";

export class MockProvider implements OddsProvider {
  readonly name = "mock";

  async fetchSnapshot(): Promise<OddsSnapshot> {
    const arbMarket: Market = {
      eventId: "mock-arb-1",
      sportKey: "basketball_nba",
      marketKey: "h2h",
      homeTeam: "Lakers",
      awayTeam: "Celtics",
      commenceTime: "2026-07-01T00:00:00Z",
      outcomes: ["Celtics", "Lakers"],
      prices: [
        { book: "draftkings", outcome: "Celtics", american: 110, decimal: americanToDecimal(110) },
        { book: "draftkings", outcome: "Lakers", american: -140, decimal: americanToDecimal(-140) },
        { book: "fanduel", outcome: "Celtics", american: -130, decimal: americanToDecimal(-130) },
        { book: "fanduel", outcome: "Lakers", american: 120, decimal: americanToDecimal(120) },
      ],
    };

    const noArbMarket: Market = {
      eventId: "mock-noarb-1",
      sportKey: "basketball_nba",
      marketKey: "h2h",
      homeTeam: "Heat",
      awayTeam: "Knicks",
      commenceTime: "2026-07-01T00:00:00Z",
      outcomes: ["Knicks", "Heat"],
      prices: [
        { book: "draftkings", outcome: "Knicks", american: -110, decimal: americanToDecimal(-110) },
        { book: "fanduel", outcome: "Heat", american: -110, decimal: americanToDecimal(-110) },
      ],
    };

    // A player-prop arb: Over the points line at one book vs Under at another, same line,
    // each carrying a pre-filled bet-slip deep link (as includeLinks=true would return).
    const propArb: Market = {
      eventId: "mock-arb-1",
      sportKey: "basketball_nba",
      marketKey: "player_points",
      homeTeam: "Lakers",
      awayTeam: "Celtics",
      commenceTime: "2026-07-01T00:00:00Z",
      player: "Jayson Tatum",
      line: 27.5,
      outcomes: ["Over", "Under"],
      prices: [
        {
          book: "draftkings",
          outcome: "Over",
          american: 110,
          decimal: americanToDecimal(110),
          point: 27.5,
          link: "https://sportsbook.draftkings.com/event/mock?outcome=tatum-o27.5",
        },
        {
          book: "fanduel",
          outcome: "Under",
          american: 120,
          decimal: americanToDecimal(120),
          point: 27.5,
          link: "https://sportsbook.fanduel.com/addToBetslip?selectionId=tatum-u27.5",
        },
      ],
    };

    // A +EV prop: two books BOTH price Over/Under, but FanDuel's Over is off-market
    // (2.30 where consensus fair ≈ 47%), making FD Over a positive-EV single bet.
    const evProp: Market = {
      eventId: "mock-ev-1",
      sportKey: "basketball_nba",
      marketKey: "player_points",
      homeTeam: "Lakers",
      awayTeam: "Celtics",
      commenceTime: "2026-07-01T00:00:00Z",
      player: "Anthony Davis",
      line: 19.5,
      outcomes: ["Over", "Under"],
      prices: [
        { book: "draftkings", outcome: "Over", decimal: 2.0, point: 19.5, link: "https://sportsbook.draftkings.com/event/mock?sel=ad-o19.5" },
        { book: "draftkings", outcome: "Under", decimal: 1.8, point: 19.5, link: "https://sportsbook.draftkings.com/event/mock?sel=ad-u19.5" },
        { book: "fanduel", outcome: "Over", decimal: 2.3, point: 19.5, link: "https://sportsbook.fanduel.com/addToBetslip?sel=ad-o19.5" },
        { book: "fanduel", outcome: "Under", decimal: 1.7, point: 19.5, link: "https://sportsbook.fanduel.com/addToBetslip?sel=ad-u19.5" },
      ],
    };

    return { fetchedAt: Date.now(), markets: [arbMarket, noArbMarket, propArb, evProp] };
  }
}
