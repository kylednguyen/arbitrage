/**
 * Verification harness for the FULL-AUTO placement workflow:
 *   find arbitrage → open both books' deeplinks → auto-fill stake → click Place Bet.
 *
 * It drives the REAL RetailBrowserExecutor through a REAL Playwright browser, but points
 * the deeplinks at a LOCAL MOCK sportsbook slip (safe stand-in) instead of DraftKings /
 * FanDuel — so nothing touches a real book, a real account, or real money.
 *
 * Run: MOCK_HTML=/abs/path/to/mock-book.html tsx src/verify/verifyPlacement.ts
 */
import { detectArb } from "../engine/arbitrage.js";
import { americanToDecimal } from "../engine/odds-math.js";
import { RetailBrowserExecutor, type BookFlow } from "../exec/retailBrowser.js";
import type { BetRequest } from "../exec/executor.js";
import type { Market } from "../odds/provider.js";

const MOCK = process.env.MOCK_HTML;
if (!MOCK) throw new Error("Set MOCK_HTML to the absolute path of mock-book.html");

const SCRATCH = process.env.SCRATCH ?? "/tmp";

/** Build a file:// deeplink to the mock slip encoding the live odds the slip will show. */
function deeplink(book: string, sel: string, liveDecimal: number): string {
  const u = new URL(`file://${MOCK}`);
  u.searchParams.set("book", book);
  u.searchParams.set("sel", sel);
  u.searchParams.set("decimal", liveDecimal.toFixed(2));
  return u.toString();
}

/** A REAL Playwright flow: navigate to the slip, read odds, fill stake, click Place. */
function mockFlow(): BookFlow {
  return {
    async stageBet(page, req: BetRequest) {
      await page.goto(req.leg.link!);
      const oddsText = await page.locator("#odds").innerText();
      const liveDecimal = parseFloat(oddsText);
      await page.fill("#stake", req.leg.stake.toFixed(2));
      return { liveDecimal };
    },
    async submit(page) {
      await page.click("#place");
      await page.locator('#receipt[data-placed="true"]').waitFor({ state: "visible", timeout: 5000 });
    },
  };
}

function betReq(arbKey: string, leg: any): BetRequest {
  return {
    arbKey,
    eventId: "evtP",
    sportKey: "basketball_nba",
    marketKey: "player_points",
    matchup: "Celtics @ Lakers",
    leg,
    priceTolerance: 0.02,
  };
}

async function main() {
  let failures = 0;
  const say = (s: string) => console.log(s);

  // ── Build a real prop arb whose deeplinks point at the mock slip ────────────────
  const overDec = americanToDecimal(110); // 2.10
  const underDec = americanToDecimal(120); // 2.20
  const market: Market = {
    eventId: "evtP",
    sportKey: "basketball_nba",
    marketKey: "player_points",
    homeTeam: "Lakers",
    awayTeam: "Celtics",
    commenceTime: "2026-07-01T00:00:00Z",
    player: "Jayson Tatum",
    line: 27.5,
    outcomes: ["Over", "Under"],
    prices: [
      { book: "draftkings", outcome: "Over", decimal: overDec, american: 110, point: 27.5, link: deeplink("DraftKings", "Tatum Over 27.5", overDec) },
      { book: "fanduel", outcome: "Under", decimal: underDec, american: 120, point: 27.5, link: deeplink("FanDuel", "Tatum Under 27.5", underDec) },
    ],
  };

  const arb = detectArb(market, { minEdge: 0.01, maxUnit: 100 });
  if (!arb) {
    console.error("❌ no arb detected — cannot verify placement");
    process.exit(1);
  }
  say(`\n① FOUND ARB: ${arb.player} ${arb.line} — ${(arb.roi * 100).toFixed(2)}% · profit $${arb.profit.toFixed(2)}`);
  for (const l of arb.legs) say(`   leg: ${l.outcome} @ ${l.book} dec ${l.decimal.toFixed(2)} stake $${l.stake.toFixed(2)} → ${l.link}`);

  // ── TEST A: full-auto place both legs (allowSubmit ON) ──────────────────────────
  const exec = new RetailBrowserExecutor({
    books: ["draftkings", "fanduel"],
    sessionDir: `${SCRATCH}/pw-sessions`,
    receiptDir: `${SCRATCH}/pw-receipts`,
    allowSubmit: true,
    headed: false,
  });
  exec.registerFlow("draftkings", mockFlow());
  exec.registerFlow("fanduel", mockFlow());

  say(`\n② AUTO-PLACING both legs (deeplink → fill stake → click Place Bet):`);
  let placedLegs = 0;
  for (const leg of arb.legs) {
    const res = await exec.placeLeg(betReq(arb.key, leg));
    const ok = res.ok && !!res.receipt;
    say(`   ${ok ? "✅" : "❌"} ${leg.book}: ${res.message}${res.receipt ? `  [receipt: ${res.receipt}]` : ""}`);
    if (ok) placedLegs++;
    else failures++;
  }

  // Arb correctness: BOTH sides must be covered, and the profit is GUARANTEED (not
  // expected) — the same payout comes back no matter which outcome wins.
  say(`\n   BOTH SIDES COVERED (${placedLegs}/${arb.legs.length} legs placed) — guaranteed outcome:`);
  for (const leg of arb.legs) {
    say(`     if ${leg.outcome} wins → ${leg.book} returns $${leg.stake.toFixed(2)} × ${leg.decimal.toFixed(2)} = $${leg.payoutIfWin.toFixed(2)}`);
  }
  say(
    `   staked $${arb.totalStake.toFixed(2)} → GUARANTEED return $${arb.guaranteedReturn.toFixed(2)} ` +
      `→ LOCKED PROFIT $${arb.profit.toFixed(2)} (${(arb.roi * 100).toFixed(2)}%), any result`,
  );
  if (placedLegs !== arb.legs.length) {
    say(`   ⚠️ only ${placedLegs}/${arb.legs.length} legs placed — this is NOT a locked arb, it's an EXPOSED position`);
  }

  // ── PROBE B: price drifts against us → executor must ABORT, not place ────────────
  say(`\n③ PROBE — price drift beyond tolerance (slip shows worse odds than detected):`);
  const driftedLeg = { ...arb.legs[0]!, link: deeplink("DraftKings", "Tatum Over 27.5", 1.80) }; // detected 2.10, slip 1.80
  const driftRes = await exec.placeLeg(betReq(arb.key, driftedLeg));
  const abortedOk = !driftRes.ok && /drift/.test(driftRes.message) && !driftRes.receipt;
  say(`   ${abortedOk ? "✅ aborted" : "❌ did NOT abort"}: ${driftRes.message}`);
  if (!abortedOk) failures++;

  // ── PROBE C: observe mode (allowSubmit OFF) → stage but DO NOT submit ────────────
  say(`\n④ PROBE — observe mode (ALLOW_SUBMIT off) must stage but NOT submit:`);
  const observe = new RetailBrowserExecutor({
    books: ["draftkings"],
    sessionDir: `${SCRATCH}/pw-sessions-observe`,
    receiptDir: `${SCRATCH}/pw-receipts-observe`,
    allowSubmit: false,
    headed: false,
  });
  observe.registerFlow("draftkings", mockFlow());
  const obsRes = await observe.placeLeg(betReq(arb.key, arb.legs[0]!));
  const observedOk = !obsRes.ok && /not submitted|observe/i.test(obsRes.message) && !obsRes.receipt;
  say(`   ${observedOk ? "✅ staged, not submitted" : "❌ unexpectedly submitted"}: ${obsRes.message}`);
  if (!observedOk) failures++;

  await exec.close();
  await observe.close();

  say(`\n${failures === 0 ? "PASS ✅ — all steps observed as expected" : `FAIL ❌ — ${failures} step(s) wrong`}`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((e) => {
  console.error("harness error:", e);
  process.exit(1);
});
