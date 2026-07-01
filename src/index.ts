/**
 * Main loop: poll odds → detect arbs → guardrails → place both legs → log → repeat.
 *
 * Safe by default: EXECUTOR=dry-run places nothing real. Read README before switching
 * to retail-browser mode.
 */
import { loadConfig, assertRunnable, type Config } from "./config.js";
import { TheOddsApiProvider } from "./odds/theOddsApi.js";
import { TheOddsApiPropsProvider } from "./odds/theOddsApiProps.js";
import { MockProvider } from "./odds/mockProvider.js";
import type { OddsProvider } from "./odds/provider.js";
import { detectArbs, sizeStakes, type ArbOpportunity } from "./engine/arbitrage.js";
import { detectEV } from "./engine/ev.js";
import { Store, type PlacementStatus } from "./store/db.js";
import { Guardrails } from "./risk/guardrails.js";
import { Notifier } from "./notify/alert.js";
import { DryRunExecutor } from "./exec/dryRun.js";
import { LinkExecutor } from "./exec/linkExecutor.js";
import { RetailBrowserExecutor } from "./exec/retailBrowser.js";
import type { Executor, BetRequest } from "./exec/executor.js";

/** Both providers expose quotaRemaining; read it defensively. */
function quotaOf(p: OddsProvider): string | null {
  return (p as { quotaRemaining?: string | null }).quotaRemaining ?? null;
}

async function main(): Promise<void> {
  const cfg = loadConfig();
  const mock = process.env.MOCK_ODDS === "1";
  if (!mock) assertRunnable(cfg);

  const provider: OddsProvider = mock
    ? new MockProvider()
    : cfg.marketMode === "props"
      ? new TheOddsApiPropsProvider({
          apiKey: cfg.oddsApiKey,
          sports: cfg.sports,
          regions: cfg.regions,
          markets: cfg.markets,
          books: cfg.books,
          maxEvents: cfg.maxEvents,
        })
      : new TheOddsApiProvider({
          apiKey: cfg.oddsApiKey,
          sports: cfg.sports,
          regions: cfg.regions,
          markets: cfg.markets,
          books: cfg.books,
        });
  const store = new Store(cfg.dbPath);
  const notifier = new Notifier(cfg);
  const guardrails = new Guardrails(cfg, store);
  const executor = buildExecutor(cfg);

  const edgeLabel =
    cfg.engineMode === "ev" ? `minEv=${(cfg.minEv * 100).toFixed(1)}%` : `minEdge=${(cfg.minEdge * 100).toFixed(1)}%`;
  await notifier.info(
    `▶ arbitrage started · engine=${cfg.engineMode} · market=${cfg.marketMode} · executor=${executor.kind} · ` +
      `sports=${cfg.sports.join(",")} · markets=${cfg.markets.join(",")} · ` +
      `books=${cfg.books.join(",") || "all"} · ${edgeLabel} · maxUnit=$${cfg.maxUnit}`,
  );
  if (executor.kind === "link") {
    await notifier.info(
      "Link (semi-auto) mode: the app surfaces pre-filled bet-slip links; YOU confirm and place each bet.",
    );
  } else if (executor.kind !== "dry-run") {
    await notifier.warn(
      "LIVE placement executor enabled. This drives real sportsbooks and risks real money.",
    );
  }

  let stop = false;
  const shutdown = async () => {
    stop = true;
    console.log("\nShutting down…");
    await executor.close?.();
    store.close();
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);

  // 0 = run forever; >0 stops after N iterations (handy for demos / cron-style runs).
  const maxIters = Number(process.env.MAX_ITERS ?? 0);
  let iters = 0;

  let backoff = cfg.pollMs;
  while (!stop) {
    try {
      if (guardrails.killed()) {
        await notifier.warn(`Kill switch present (${cfg.killSwitchFile}); pausing placement.`);
      } else {
        await runOnce(cfg, provider, store, guardrails, notifier, executor);
      }
      backoff = cfg.pollMs; // reset after a clean pass
    } catch (err) {
      console.error("loop error:", (err as Error).message);
      backoff = Math.min(backoff * 2, 5 * 60_000); // exponential, cap 5 min
      await notifier.warn(`loop error, backing off ${Math.round(backoff / 1000)}s: ${(err as Error).message}`);
    }

    iters += 1;
    if (maxIters > 0 && iters >= maxIters) break;
    await sleep(backoff);
  }

  await executor.close?.();
  store.close();
}

async function runOnce(
  cfg: Config,
  provider: OddsProvider,
  store: Store,
  guardrails: Guardrails,
  notifier: Notifier,
  executor: Executor,
): Promise<void> {
  const now = Date.now();
  const snapshot = await provider.fetchSnapshot();
  const opportunities =
    cfg.engineMode === "ev"
      ? detectEV(snapshot.markets, { minEv: cfg.minEv, maxUnit: cfg.maxUnit })
      : detectArbs(snapshot.markets, { minEdge: cfg.minEdge, maxUnit: cfg.maxUnit });

  const quota = quotaOf(provider);
  const label = cfg.engineMode === "ev" ? "ev" : "arbs";
  console.log(
    `[${new Date(now).toISOString()}] markets=${snapshot.markets.length} ${label}=${opportunities.length}` +
      (quota ? ` quota=${quota}` : ""),
  );

  for (const arb of opportunities) {
    await notifier.arbFound(arb);

    const decision = guardrails.evaluate(arb, now);
    if (!decision.allow) {
      console.log(`  ↳ skipped: ${decision.reason}`);
      continue;
    }

    // Re-size to the capped stake before placing. EV opportunities keep expected-value
    // semantics (profit = roi × stake, no guaranteed return); arbs use the locked figures.
    const sized = sizeStakes(arb.legs, decision.cappedStake);
    const isEv = arb.kind === "ev";
    const capped: ArbOpportunity = {
      ...arb,
      legs: sized.legs,
      totalStake: sized.totalStake,
      guaranteedReturn: isEv ? 0 : sized.guaranteedReturn,
      profit: isEv ? round2(arb.roi * sized.totalStake) : sized.profit,
    };

    await placeArb(cfg, capped, store, notifier, executor, now);
    store.markActed(arb.key);
  }
}

/**
 * Place both legs with two-leg atomicity: if the first leg fails we place nothing; if
 * the first fills but the second fails, we flag the first as EXPOSED and shout for
 * manual resolution rather than silently sitting on a naked position.
 */
async function placeArb(
  cfg: Config,
  arb: ArbOpportunity,
  store: Store,
  notifier: Notifier,
  executor: Executor,
  now: number,
): Promise<void> {
  const [first, ...rest] = arb.legs;
  if (!first) return;

  const mkReq = (leg: (typeof arb.legs)[number]): BetRequest => ({
    arbKey: arb.key,
    eventId: arb.eventId,
    sportKey: arb.sportKey,
    marketKey: arb.marketKey,
    matchup: arb.matchup,
    leg,
    priceTolerance: cfg.priceTolerance,
  });

  const record = (leg: (typeof arb.legs)[number], status: PlacementStatus, note: string) =>
    store.recordPlacement({
      ts: now,
      arbKey: arb.key,
      eventId: arb.eventId,
      book: leg.book,
      outcome: leg.outcome,
      decimal: leg.decimal,
      stake: leg.stake,
      status,
      executor: executor.kind,
      payout: leg.payoutIfWin,
      note,
    });

  const okStatus: PlacementStatus = executor.kind === "dry-run" ? "dry-run" : "placed";

  // Semi-automatic (link) mode: nothing fires until the human acts, so surface every
  // leg's deep link together and record them as "staged" — no atomicity/exposure logic.
  if (executor.kind === "link") {
    const links: string[] = [];
    for (const leg of arb.legs) {
      const r = await executor.placeLeg(mkReq(leg));
      console.log(`  ↳ ${r.message}`);
      record(leg, "staged", r.message);
      if (r.link) links.push(`${leg.outcome} @ ${leg.book}: ${r.link}`);
    }
    await notifier.info(
      `🔗 STAGED ${arb.matchup}${arb.player ? ` — ${arb.player} ${arb.line ?? ""}` : ""} · ` +
        `profit $${arb.profit.toFixed(2)} (${(arb.roi * 100).toFixed(2)}%) · open both slips NOW and confirm:\n` +
        (links.length ? links.map((l) => `  ${l}`).join("\n") : "  (no deep links on feed — open books manually)"),
    );
    return;
  }

  // Leg 1.
  const r1 = await executor.placeLeg(mkReq(first));
  console.log(`  ↳ ${r1.message}`);
  if (!r1.ok) {
    record(first, "failed", r1.message);
    return; // nothing placed; no exposure.
  }
  record(first, okStatus, r1.message);

  // Remaining legs. Any failure here leaves the already-placed legs EXPOSED.
  for (const leg of rest) {
    const r = await executor.placeLeg(mkReq(leg));
    console.log(`  ↳ ${r.message}`);
    if (r.ok) {
      record(leg, okStatus, r.message);
    } else {
      record(leg, "failed", r.message);
      // Re-tag every already-placed leg of this arb as exposed and alert loudly.
      record(first, "exposed", `partner leg failed on ${leg.book}: ${r.message}`);
      await notifier.warn(
        `EXPOSED: ${arb.matchup} — placed ${first.outcome}@${first.book} $${first.stake.toFixed(
          2,
        )} but ${leg.outcome}@${leg.book} failed. Resolve manually.`,
      );
      return;
    }
  }

  const payouts = arb.legs
    .map((l) => `if ${l.outcome} wins → ${l.book} returns $${l.payoutIfWin.toFixed(2)}`)
    .join("; ");
  await notifier.info(
    `✅ placed BOTH legs · ${arb.matchup} — staked $${arb.totalStake.toFixed(2)} → ` +
      `GUARANTEED $${arb.guaranteedReturn.toFixed(2)} = locked profit $${arb.profit.toFixed(2)} ` +
      `(${(arb.roi * 100).toFixed(2)}%) regardless of result [${payouts}]`,
  );
}

function buildExecutor(cfg: Config): Executor {
  if (cfg.executor === "dry-run") return new DryRunExecutor();
  if (cfg.executor === "link") return new LinkExecutor();

  return new RetailBrowserExecutor({
    books: cfg.books.length ? cfg.books : ["draftkings", "fanduel", "betmgm"],
    sessionDir: "playwright-sessions",
    receiptDir: "receipts",
    allowSubmit: process.env.ALLOW_SUBMIT === "yes-i-understand",
    headed: process.env.HEADED === "1",
  });
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

function round2(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

main().catch((err) => {
  console.error("fatal:", err);
  process.exit(1);
});
