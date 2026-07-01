import { describe, it, expect } from "vitest";
import { eventToPropMarkets } from "../src/odds/theOddsApiProps.js";
import { detectArb, arbKey } from "../src/engine/arbitrage.js";
import { LinkExecutor } from "../src/exec/linkExecutor.js";
import type { Market } from "../src/odds/provider.js";

// A raw per-event odds payload as The Odds API returns for player_points with
// includeLinks/includeSids, two players across two books.
const rawEvent = {
  id: "evtP",
  sport_key: "basketball_nba",
  commence_time: "2026-07-01T00:00:00Z",
  home_team: "Lakers",
  away_team: "Celtics",
  bookmakers: [
    {
      key: "draftkings",
      markets: [
        {
          key: "player_points",
          outcomes: [
            { name: "Over", description: "Jayson Tatum", point: 27.5, price: 2.1, link: "dk-tatum-o" },
            { name: "Under", description: "Jayson Tatum", point: 27.5, price: 1.75, link: "dk-tatum-u" },
            { name: "Over", description: "LeBron James", point: 25.5, price: 1.9, link: "dk-lbj-o" },
            { name: "Under", description: "LeBron James", point: 25.5, price: 1.9, link: "dk-lbj-u" },
          ],
        },
      ],
    },
    {
      key: "fanduel",
      markets: [
        {
          key: "player_points",
          outcomes: [
            { name: "Over", description: "Jayson Tatum", point: 27.5, price: 1.75, link: "fd-tatum-o" },
            { name: "Under", description: "Jayson Tatum", point: 27.5, price: 2.2, link: "fd-tatum-u" },
          ],
        },
      ],
    },
  ],
};

describe("eventToPropMarkets", () => {
  it("splits one API prop market into per-(player,line) 2-outcome markets", () => {
    const markets = eventToPropMarkets(rawEvent as any, new Set());
    // Tatum (both books) + LeBron (dk only) = 2 logical markets.
    const tatum = markets.find((m) => m.player === "Jayson Tatum")!;
    const lebron = markets.find((m) => m.player === "LeBron James")!;
    expect(tatum).toBeTruthy();
    expect(lebron).toBeTruthy();
    expect(tatum.marketKey).toBe("player_points");
    expect(tatum.line).toBe(27.5);
    expect(tatum.outcomes).toEqual(["Over", "Under"]); // Over first
    // Tatum has prices from both books; LeBron only from draftkings.
    expect(new Set(tatum.prices.map((p) => p.book))).toEqual(new Set(["draftkings", "fanduel"]));
    expect(new Set(lebron.prices.map((p) => p.book))).toEqual(new Set(["draftkings"]));
  });

  it("respects the book filter", () => {
    const markets = eventToPropMarkets(rawEvent as any, new Set(["fanduel"]));
    const tatum = markets.find((m) => m.player === "Jayson Tatum");
    // Only fanduel prices survive → still a 2-outcome market (FD has both O/U).
    expect(tatum!.prices.every((p) => p.book === "fanduel")).toBe(true);
  });
});

describe("detectArb on a player prop", () => {
  it("finds Over@DK (+110) vs Under@FD (+120) and carries player/line/link", () => {
    const markets = eventToPropMarkets(rawEvent as any, new Set());
    const tatum = markets.find((m) => m.player === "Jayson Tatum")!;
    const arb = detectArb(tatum, { minEdge: 0.01, maxUnit: 100 })!;
    expect(arb).toBeTruthy();
    expect(arb.player).toBe("Jayson Tatum");
    expect(arb.line).toBe(27.5);

    const over = arb.legs.find((l) => l.outcome === "Over")!;
    const under = arb.legs.find((l) => l.outcome === "Under")!;
    expect(over.book).toBe("draftkings"); // DK 2.10 beats FD 1.75 for Over
    expect(over.link).toBe("dk-tatum-o");
    expect(under.book).toBe("fanduel"); // FD 2.20 beats DK 1.75 for Under
    expect(under.link).toBe("fd-tatum-u");
    expect(arb.profit).toBeGreaterThan(0);
  });
});

describe("arbKey uniqueness for props", () => {
  it("two players in the same event+market never collide", () => {
    const mk = (player: string, line: number): Market => ({
      eventId: "e1",
      sportKey: "basketball_nba",
      marketKey: "player_points",
      homeTeam: "H",
      awayTeam: "A",
      commenceTime: "2026-07-01T00:00:00Z",
      player,
      line,
      outcomes: ["Over", "Under"],
      prices: [
        { book: "b1", outcome: "Over", decimal: 2.1 },
        { book: "b2", outcome: "Under", decimal: 2.2 },
      ],
    });
    const a = mk("Jayson Tatum", 27.5);
    const b = mk("LeBron James", 25.5);
    expect(arbKey(a, a.prices.map((p) => ({ outcome: p.outcome, book: p.book, decimal: p.decimal })))).not.toBe(
      arbKey(b, b.prices.map((p) => ({ outcome: p.outcome, book: p.book, decimal: p.decimal }))),
    );
  });
});

describe("LinkExecutor", () => {
  it("stages a leg with its deep link (manual, never auto-places)", async () => {
    const exec = new LinkExecutor();
    const res = await exec.placeLeg({
      arbKey: "k",
      eventId: "e",
      sportKey: "basketball_nba",
      marketKey: "player_points",
      matchup: "A @ H",
      leg: { outcome: "Over", book: "draftkings", decimal: 2.1, stake: 50, payoutIfWin: 105, link: "dk-link" },
      priceTolerance: 0.02,
    });
    expect(res.ok).toBe(true);
    expect(res.manual).toBe(true);
    expect(res.link).toBe("dk-link");
    expect(res.message).toContain("dk-link");
  });
});
