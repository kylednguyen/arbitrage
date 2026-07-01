import { describe, it, expect } from "vitest";
import { detectArb, detectArbs, sizeStakes } from "../src/engine/arbitrage.js";
import { americanToDecimal } from "../src/engine/odds-math.js";
import type { Market } from "../src/odds/provider.js";

/** Build a 2-outcome moneyline market from per-book American prices. */
function makeMarket(prices: {
  book: string;
  outcome: string;
  american: number;
}[]): Market {
  return {
    eventId: "evt1",
    sportKey: "basketball_nba",
    marketKey: "h2h",
    homeTeam: "Home",
    awayTeam: "Away",
    commenceTime: "2026-07-01T00:00:00Z",
    outcomes: ["Away", "Home"],
    prices: prices.map((p) => ({
      book: p.book,
      outcome: p.outcome,
      american: p.american,
      decimal: americanToDecimal(p.american),
    })),
  };
}

describe("detectArb — the +110/+120 opposite-outcome example", () => {
  const market = makeMarket([
    { book: "draftkings", outcome: "Away", american: 110 }, // dA = 2.10
    { book: "fanduel", outcome: "Home", american: 120 }, // dB = 2.20
    // Weaker prices on each book that must be ignored in favor of the best.
    { book: "fanduel", outcome: "Away", american: 100 },
    { book: "draftkings", outcome: "Home", american: 105 },
  ]);

  it("detects the arbitrage and picks the best book per side", () => {
    const arb = detectArb(market, { minEdge: 0.01, maxUnit: 100 })!;
    expect(arb).not.toBeNull();

    const away = arb.legs.find((l) => l.outcome === "Away")!;
    const home = arb.legs.find((l) => l.outcome === "Home")!;
    expect(away.book).toBe("draftkings");
    expect(away.american).toBe(110);
    expect(home.book).toBe("fanduel");
    expect(home.american).toBe(120);
  });

  it("computes book sum ~0.9307 and ROI ~7.4%", () => {
    const arb = detectArb(market, { minEdge: 0.01, maxUnit: 100 })!;
    expect(arb.bookSum).toBeCloseTo(0.9307, 3);
    // roi = 1/0.9307 - 1 ≈ 0.0744
    expect(arb.roi).toBeCloseTo(0.0744, 3);
  });

  it("splits the $100 stake so both outcomes return the same amount", () => {
    const arb = detectArb(market, { minEdge: 0.01, maxUnit: 100 })!;
    const away = arb.legs.find((l) => l.outcome === "Away")!;
    const home = arb.legs.find((l) => l.outcome === "Home")!;

    // stakeAway = 100 * (1/2.10)/0.9307 ≈ 51.17 ; stakeHome ≈ 48.83
    expect(away.stake).toBeCloseTo(51.17, 1);
    expect(home.stake).toBeCloseTo(48.83, 1);

    // Both legs pay out the same (within a rounding cent).
    expect(away.payoutIfWin).toBeCloseTo(home.payoutIfWin, 0);

    // Guaranteed profit is positive.
    expect(arb.profit).toBeGreaterThan(0);
    expect(arb.totalStake).toBeCloseTo(100, 1);
    expect(arb.guaranteedReturn).toBeGreaterThan(arb.totalStake);
  });
});

describe("detectArb — no arbitrage", () => {
  it("returns null for a normal vigged market (-110/-110)", () => {
    const market = makeMarket([
      { book: "draftkings", outcome: "Away", american: -110 },
      { book: "fanduel", outcome: "Home", american: -110 },
    ]);
    expect(detectArb(market, { minEdge: 0.01, maxUnit: 100 })).toBeNull();
  });

  it("returns null when a side is missing", () => {
    const market = makeMarket([
      { book: "draftkings", outcome: "Away", american: 110 },
    ]);
    expect(detectArb(market, { minEdge: 0.01, maxUnit: 100 })).toBeNull();
  });

  it("respects minEdge — rejects a thin arb below threshold", () => {
    // +101 / +101 → book sum ≈ 0.995, roi ≈ 0.5%, below a 1% floor.
    const market = makeMarket([
      { book: "draftkings", outcome: "Away", american: 101 },
      { book: "fanduel", outcome: "Home", american: 101 },
    ]);
    expect(detectArb(market, { minEdge: 0.01, maxUnit: 100 })).toBeNull();
    expect(detectArb(market, { minEdge: 0.001, maxUnit: 100 })).not.toBeNull();
  });
});

describe("sizeStakes", () => {
  it("equalizes payouts across legs", () => {
    const { legs, profit } = sizeStakes(
      [
        { outcome: "A", book: "b1", decimal: 2.1 },
        { outcome: "B", book: "b2", decimal: 2.2 },
      ],
      100,
    );
    expect(legs[0]!.payoutIfWin).toBeCloseTo(legs[1]!.payoutIfWin, 0);
    expect(profit).toBeGreaterThan(0);
  });
});

describe("detectArbs — sorting", () => {
  it("returns opportunities sorted by ROI descending", () => {
    const thin = makeMarket([
      { book: "b1", outcome: "Away", american: 105 },
      { book: "b2", outcome: "Home", american: 105 },
    ]);
    const fat = {
      ...makeMarket([
        { book: "b1", outcome: "Away", american: 130 },
        { book: "b2", outcome: "Home", american: 130 },
      ]),
      eventId: "evt2",
    };
    const arbs = detectArbs([thin, fat], { minEdge: 0.001, maxUnit: 100 });
    expect(arbs).toHaveLength(2);
    expect(arbs[0]!.eventId).toBe("evt2"); // fatter arb first
    expect(arbs[0]!.roi).toBeGreaterThan(arbs[1]!.roi);
  });
});
