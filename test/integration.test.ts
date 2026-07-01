import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { writeFileSync, rmSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { detectArb } from "../src/engine/arbitrage.js";
import { americanToDecimal } from "../src/engine/odds-math.js";
import { Store } from "../src/store/db.js";
import { Guardrails } from "../src/risk/guardrails.js";
import { DryRunExecutor } from "../src/exec/dryRun.js";
import type { Config } from "../src/config.js";
import type { Market } from "../src/odds/provider.js";

function baseConfig(overrides: Partial<Config>, killFile: string): Config {
  return {
    oddsApiKey: "test",
    sports: ["basketball_nba"],
    regions: ["us"],
    markets: ["h2h"],
    books: ["draftkings", "fanduel"],
    marketMode: "featured",
    maxEvents: 0,
    engineMode: "arb",
    minEv: 0.02,
    minEdge: 0.01,
    maxUnit: 100,
    bankroll: 1000,
    maxBookExposure: 500,
    maxDailyStake: 2000,
    maxDailyLoss: 200,
    pollMs: 15000,
    executor: "dry-run",
    priceTolerance: 0.02,
    killSwitchFile: killFile,
    dbPath: ":memory:",
    ...overrides,
  };
}

function arbMarket(): Market {
  return {
    eventId: "evt1",
    sportKey: "basketball_nba",
    marketKey: "h2h",
    homeTeam: "Home",
    awayTeam: "Away",
    commenceTime: "2026-07-01T00:00:00Z",
    outcomes: ["Away", "Home"],
    prices: [
      { book: "draftkings", outcome: "Away", american: 110, decimal: americanToDecimal(110) },
      { book: "fanduel", outcome: "Home", american: 120, decimal: americanToDecimal(120) },
    ],
  };
}

describe("full pipeline (offline)", () => {
  let store: Store;
  let killFile: string;
  const now = Date.UTC(2026, 6, 1, 18, 0, 0); // fixed clock

  beforeEach(() => {
    store = new Store(":memory:");
    killFile = join(mkdtempSync(join(tmpdir(), "arb-")), "STOP");
  });
  afterEach(() => {
    store.close();
    try {
      rmSync(killFile);
    } catch {
      /* not present */
    }
  });

  it("detects → guards → dry-run places → records to DB", async () => {
    const cfg = baseConfig({}, killFile);
    const guards = new Guardrails(cfg, store);
    const exec = new DryRunExecutor();

    const arb = detectArb(arbMarket(), { minEdge: cfg.minEdge, maxUnit: cfg.maxUnit })!;
    expect(arb).toBeTruthy();

    const decision = guards.evaluate(arb, now);
    expect(decision.allow).toBe(true);
    expect(decision.cappedStake).toBeCloseTo(100, 1);

    for (const leg of arb.legs) {
      const res = await exec.placeLeg({
        arbKey: arb.key,
        eventId: arb.eventId,
        sportKey: arb.sportKey,
        marketKey: arb.marketKey,
        matchup: arb.matchup,
        leg,
        priceTolerance: cfg.priceTolerance,
      });
      expect(res.ok).toBe(true);
      store.recordPlacement({
        ts: now,
        arbKey: arb.key,
        eventId: arb.eventId,
        book: leg.book,
        outcome: leg.outcome,
        decimal: leg.decimal,
        stake: leg.stake,
        status: "dry-run",
        executor: exec.kind,
        payout: leg.payoutIfWin,
      });
    }
    store.markActed(arb.key);

    // Both legs recorded; daily stake ≈ total.
    expect(store.dailyStake(now)).toBeCloseTo(100, 0);
  });

  it("dedups: a second evaluate after markActed is blocked", () => {
    const cfg = baseConfig({}, killFile);
    const guards = new Guardrails(cfg, store);
    const arb = detectArb(arbMarket(), { minEdge: cfg.minEdge, maxUnit: cfg.maxUnit })!;

    expect(guards.evaluate(arb, now).allow).toBe(true);
    store.markActed(arb.key);
    const second = guards.evaluate(arb, now);
    expect(second.allow).toBe(false);
    expect(second.reason).toMatch(/already acted/);
  });

  it("kill switch blocks placement", () => {
    const cfg = baseConfig({}, killFile);
    const guards = new Guardrails(cfg, store);
    writeFileSync(killFile, "stop");
    expect(guards.killed()).toBe(true);
    const arb = detectArb(arbMarket(), { minEdge: cfg.minEdge, maxUnit: cfg.maxUnit })!;
    const d = guards.evaluate(arb, now);
    expect(d.allow).toBe(false);
    expect(d.reason).toMatch(/kill switch/);
  });

  it("per-bet cap scales stake down to maxUnit", () => {
    const cfg = baseConfig({ maxUnit: 40 }, killFile);
    const guards = new Guardrails(cfg, store);
    const arb = detectArb(arbMarket(), { minEdge: cfg.minEdge, maxUnit: 40 })!;
    const d = guards.evaluate(arb, now);
    expect(d.allow).toBe(true);
    expect(d.cappedStake).toBeLessThanOrEqual(40);
    expect(d.cappedStake).toBeGreaterThan(0);
  });

  it("daily stake cap blocks once exhausted", () => {
    const cfg = baseConfig({ maxDailyStake: 50, maxUnit: 100 }, killFile);
    const guards = new Guardrails(cfg, store);
    // Pre-load 50 of stake today.
    store.recordPlacement({
      ts: now,
      arbKey: "prior",
      eventId: "e0",
      book: "draftkings",
      outcome: "X",
      decimal: 2,
      stake: 50,
      status: "dry-run",
      executor: "dry-run",
      payout: 100,
    });
    const arb = detectArb(arbMarket(), { minEdge: cfg.minEdge, maxUnit: 100 })!;
    const d = guards.evaluate(arb, now);
    expect(d.allow).toBe(false);
    expect(d.reason).toMatch(/daily stake cap/);
  });
});
