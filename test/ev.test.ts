import { describe, it, expect } from "vitest";
import { devig, detectEVForMarket } from "../src/engine/ev.js";
import type { Market } from "../src/odds/provider.js";

function market(prices: { book: string; outcome: string; decimal: number; link?: string }[]): Market {
  return {
    eventId: "e1",
    sportKey: "basketball_nba",
    marketKey: "player_points",
    homeTeam: "Lakers",
    awayTeam: "Celtics",
    commenceTime: "2026-07-01T00:00:00Z",
    player: "Anthony Davis",
    line: 19.5,
    outcomes: ["Over", "Under"],
    prices,
  };
}

describe("devig", () => {
  it("normalizes two prices to fair probabilities summing to 1", () => {
    const f = devig(1.9091, 1.9091); // -110 / -110
    expect(f.over + f.under).toBeCloseTo(1, 10);
    expect(f.over).toBeCloseTo(0.5, 3);
  });

  it("gives the favorite the higher fair probability", () => {
    const f = devig(1.5, 2.6); // Over is the heavy favorite
    expect(f.over).toBeGreaterThan(f.under);
    expect(f.over + f.under).toBeCloseTo(1, 10);
  });
});

describe("detectEVForMarket", () => {
  it("flags a book whose price beats the consensus fair value", () => {
    // DK: Over 2.00 / Under 1.80 → fair Over ≈ 0.4737
    // FD: Over 2.30 / Under 1.70 → FD Over vs consensus(DK) = 0.4737*2.30-1 ≈ +8.9%
    const m = market([
      { book: "draftkings", outcome: "Over", decimal: 2.0 },
      { book: "draftkings", outcome: "Under", decimal: 1.8 },
      { book: "fanduel", outcome: "Over", decimal: 2.3, link: "fd-over" },
      { book: "fanduel", outcome: "Under", decimal: 1.7 },
    ]);
    const evs = detectEVForMarket(m, { minEv: 0.02, maxUnit: 100 });
    const best = evs[0]!;
    expect(best).toBeTruthy();
    expect(best.kind).toBe("ev");
    expect(best.legs).toHaveLength(1);
    expect(best.legs[0]!.book).toBe("fanduel");
    expect(best.legs[0]!.outcome).toBe("Over");
    expect(best.legs[0]!.link).toBe("fd-over");
    expect(best.roi).toBeGreaterThan(0.05); // ~8.9%
    expect(best.fairProb).toBeGreaterThan(0.45);
    expect(best.guaranteedReturn).toBe(0); // EV is not guaranteed
  });

  it("returns nothing for a fair market (no edge)", () => {
    const m = market([
      { book: "draftkings", outcome: "Over", decimal: 1.95 },
      { book: "draftkings", outcome: "Under", decimal: 1.95 },
      { book: "fanduel", outcome: "Over", decimal: 1.95 },
      { book: "fanduel", outcome: "Under", decimal: 1.95 },
    ]);
    expect(detectEVForMarket(m, { minEv: 0.02, maxUnit: 100 })).toHaveLength(0);
  });

  it("needs at least two two-sided books to form a consensus", () => {
    const m = market([
      { book: "draftkings", outcome: "Over", decimal: 2.3 },
      { book: "fanduel", outcome: "Under", decimal: 1.7 }, // neither book is two-sided
    ]);
    expect(detectEVForMarket(m, { minEv: 0.02, maxUnit: 100 })).toHaveLength(0);
  });

  it("respects minEv threshold", () => {
    const m = market([
      { book: "draftkings", outcome: "Over", decimal: 2.0 },
      { book: "draftkings", outcome: "Under", decimal: 1.8 },
      { book: "fanduel", outcome: "Over", decimal: 2.3 },
      { book: "fanduel", outcome: "Under", decimal: 1.7 },
    ]);
    // ~8.9% edge exists, so a 20% floor rejects it.
    expect(detectEVForMarket(m, { minEv: 0.2, maxUnit: 100 })).toHaveLength(0);
  });
});
