# Sportsbook Arbitrage System

Fetches live game odds, detects guaranteed-profit **arbitrage** across books (e.g. +110
on one outcome, +120 on the opposing outcome at another book), sizes the stakes, and
places both legs — with hard safety guardrails and a **dry-run default**.

## ⚠️ Read this first

- **US retail books (DraftKings/FanDuel/BetMGM) have no betting API.** The only way to
  place programmatically is browser automation (Playwright driving the real site). That
  **violates their Terms of Service** and is defended with anti-bot fingerprinting, MFA,
  CAPTCHAs, and **GeoComply** geolocation. Arbitrage accounts get **limited or banned**.
- **Latency kills arbs.** Odds move between detection and placement. If one leg fills and
  the other doesn't, you're *exposed*, not arbed. The engine has a two-leg atomicity
  guard, but with a polling feed some detected arbs will already be stale.
- **You own the legal/financial/ToS risk** of enabling live placement. Prove the engine
  in dry-run first.

## Architecture

```
OddsProvider → Arb Engine (detect + size) → Guardrails → Executor → SQLite + Alerts
(The Odds API)  (pure, unit-tested)          (caps/kill)  (dry-run |
                                                           retail-browser)
```

| Area | File |
|------|------|
| Odds feed (swappable) | `src/odds/theOddsApi.ts`, `src/odds/provider.ts`, `src/odds/mockProvider.ts` |
| Math + arbitrage | `src/engine/odds-math.ts`, `src/engine/arbitrage.ts` |
| Risk guardrails | `src/risk/guardrails.ts` |
| Executors | `src/exec/dryRun.ts`, `src/exec/retailBrowser.ts` |
| Storage | `src/store/db.ts` (SQLite) |
| Notifications | `src/notify/alert.ts` (console + Telegram/webhook) |
| Main loop | `src/index.ts` |

## Setup

```bash
npm install
cp .env.example .env      # then add ODDS_API_KEY from https://the-odds-api.com/
```

## Run

```bash
# Offline demo — full pipeline, no API key, places nothing real:
MOCK_ODDS=1 MAX_ITERS=2 npm start

# Offline demo of props + semi-auto link mode (prints pre-filled bet-slip links):
MOCK_ODDS=1 EXECUTOR=link MAX_ITERS=1 npm start

# Live NBA player-prop detection in dry-run (needs ODDS_API_KEY; places nothing):
MARKET_MODE=props MARKETS=player_points,player_rebounds,player_assists npm start

# Live props with semi-auto link placement (you confirm each bet):
MARKET_MODE=props EXECUTOR=link npm start

# Tests (math + full offline pipeline):
npm test
```

Key env vars (see `.env.example` for all): `ODDS_API_KEY`, `SPORTS`, `BOOKS`, `MIN_EDGE`,
`MAX_UNIT`, `BANKROLL`, `MAX_BOOK_EXPOSURE`, `MAX_DAILY_STAKE`, `MAX_DAILY_LOSS`,
`POLL_MS`, `EXECUTOR`, `PRICE_TOLERANCE`, `KILL_SWITCH_FILE`.

### Kill switch

Create the file named by `KILL_SWITCH_FILE` (default `STOP`) to halt all placement on the
next loop iteration:

```bash
touch STOP     # pause placement
rm STOP        # resume
```

## Player props (main market) & credit cost

Player props come from The Odds API's **per-event** endpoint, so a poll of the whole
slate costs **games × prop-markets × regions credits** (the `/events` listing is free).
That is dramatically more than moneyline. Set `MARKET_MODE=props` and `MARKETS` to prop
keys (e.g. `player_points,player_rebounds,player_assists`).

Monthly credit estimates for NBA (1 region, ~27 game-days, upper-bound):

| Setup | games × markets | poll every | credits/mo | Plan |
|-------|-----------------|-----------|-----------|------|
| Relaxed monitor | 8 × 3 | ~8 min | ~19k | **20K — $30** |
| Relaxed | 8 × 3 | 5 min | ~32k | 100K — $59 |
| Active | 8 × 5 | 60 s | ~325k | **5M — $119** |
| Aggressive | 10 × 8 | 20 s | ~1.95M | 5M — $119 |
| Near-real-time | 12 × 10 | 5 s | ~14M | 15M — $249 |

Real arbs vanish in seconds, so useful setups land in the **Active/Aggressive** band →
**5M ($119/mo)** is the practical recommendation. Free 500/mo only survives ~20 polls.
Levers: poll interval (biggest), market count, then regions (each extra region ×2). Cap
games/poll with `MAX_EVENTS`. Prices/tiers verified 2026-06-30 from the-odds-api.com and
change without notice.

**Prop matching gotchas:** match on market + player (`description`) + line (`point`) +
Over/Under. Different lines (25.5 vs 26.5) are a **middle**, not a locked arb. Books spell
player names differently — handled by the normalizer in `src/engine/players.ts`
(`normalizePlayer` folds case/punctuation/diacritics/suffixes and "Last, First" ordering
so variants group together). Alternate lines (`player_points_alternate`) are separate
markets (more credits). Caesars key is `williamhill_us` and needs a paid plan.

## Engine modes: arb vs +EV

`ENGINE_MODE=arb` (default) finds **locked** two-book arbitrage (guaranteed profit).
Pure prop arbs are rare. `ENGINE_MODE=ev` instead flags **+EV single bets**: it de-vigs
each book's two-sided price into a fair probability, builds a consensus from the *other*
books, and flags any price that beats it by `MIN_EV`. Far more opportunities, but profit
is **expected, not guaranteed** — you need volume and discipline to realize it. EV
opportunities reuse the same guardrails/executor/storage path (as single-leg bets).

```bash
MOCK_ODDS=1 ENGINE_MODE=ev EXECUTOR=link MAX_ITERS=1 npm start   # offline +EV demo
MARKET_MODE=props ENGINE_MODE=ev npm start                        # live +EV props (dry-run)
```

## Executors

- **`dry-run`** (default): simulates placement, no real bets. Validates sizing,
  guardrails, exposure tracking, and alerts against live-detected arbs.
- **`link`** (semi-auto, recommended for real use): the realistic "place with the link"
  path. Uses `includeLinks=true` to surface each leg's **pre-filled bet-slip deep link** —
  you tap it, confirm stake, and place. Nothing fires until you act, so there is no
  half-filled-leg exposure (recorded as `staged`). Note: links **pre-fill but do not lock
  odds/stake**, and may not reliably carry an arbitrary prop selection.
- **`retail-browser`** (opt-in, high risk): Playwright full-auto for US retail books.
  There is **no betting API** — this drives the real site, **violates ToS**, and faces
  GeoComply geolocation + device fingerprinting + MFA + CAPTCHA + bot detection; arb
  accounts get **limited/banned** (props fastest of all). Ships **disabled**, in observe
  mode; submitting needs `ALLOW_SUBMIT=yes-i-understand`, and the per-book flows in
  `src/exec/retailBrowser.ts` are stubs you must fill in.

```bash
# Observe mode: stages bets, reads live prices, never submits.
EXECUTOR=retail-browser HEADED=1 npm start
# Only after proving everything, and at your own risk:
EXECUTOR=retail-browser ALLOW_SUBMIT=yes-i-understand npm start
```

## Recommended rollout

1. `npm test` — math is provably correct (incl. the +110/+120 example).
2. `MOCK_ODDS=1 npm start` — watch the full loop offline.
3. Live dry-run with your API key — confirm real arbs, stakes, caps, dedup, alerts.
4. `retail-browser` in observe mode — confirm the browser reaches the right slip.
5. Single small-stake manual-confirm placement, then consider full auto — knowing the
   ToS/ban/financial risk is yours.

## Operating requirements (not code)

Real arbitrage needs funded, verified accounts on **every** book you place on, with
balances sized for your `MAX_UNIT`, plus the ability to withdraw. Books limit/ban
arbitrage accounts; this software cannot prevent that.
