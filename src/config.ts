/**
 * Typed configuration loaded from environment (.env). Fail fast on anything the engine
 * cannot run without; apply sane defaults to the rest.
 */
import "dotenv/config";

function num(name: string, def: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw === "") return def;
  const n = Number(raw);
  if (!Number.isFinite(n)) throw new Error(`Env ${name} must be a number, got "${raw}"`);
  return n;
}

function list(name: string, def: string[] = []): string[] {
  const raw = process.env[name];
  if (!raw) return def;
  return raw
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
}

export type ExecutorKind = "dry-run" | "link" | "retail-browser";
export type MarketMode = "featured" | "props";
export type EngineMode = "arb" | "ev";

export interface Config {
  // Odds feed
  oddsApiKey: string;
  sports: string[];
  regions: string[];
  markets: string[];
  books: string[]; // empty = allow all books
  /** "featured" (h2h/spreads/totals) or "props" (per-event player props). */
  marketMode: MarketMode;
  /** Cap events pulled per poll in props mode to control credit spend (0 = all). */
  maxEvents: number;
  /** "arb" (locked two-book arbitrage) or "ev" (positive expected value, single bet). */
  engineMode: EngineMode;
  /** Minimum expected value fraction to act on in EV mode (0.02 = 2%). */
  minEv: number;

  // Engine / risk
  minEdge: number;
  maxUnit: number;
  bankroll: number;
  maxBookExposure: number;
  maxDailyStake: number;
  maxDailyLoss: number;
  pollMs: number;

  // Execution
  executor: ExecutorKind;
  priceTolerance: number;
  killSwitchFile: string;

  // Notifications
  telegramBotToken?: string;
  telegramChatId?: string;
  webhookUrl?: string;

  // Storage
  dbPath: string;
}

export function loadConfig(): Config {
  const executor = (process.env.EXECUTOR ?? "dry-run") as ExecutorKind;
  if (!["dry-run", "link", "retail-browser"].includes(executor)) {
    throw new Error(`EXECUTOR must be "dry-run", "link", or "retail-browser", got "${executor}"`);
  }

  const marketMode = (process.env.MARKET_MODE ?? "featured") as MarketMode;
  if (marketMode !== "featured" && marketMode !== "props") {
    throw new Error(`MARKET_MODE must be "featured" or "props", got "${marketMode}"`);
  }

  const engineMode = (process.env.ENGINE_MODE ?? "arb") as EngineMode;
  if (engineMode !== "arb" && engineMode !== "ev") {
    throw new Error(`ENGINE_MODE must be "arb" or "ev", got "${engineMode}"`);
  }

  const oddsApiKey = process.env.ODDS_API_KEY ?? "";

  return {
    oddsApiKey,
    sports: list("SPORTS", ["basketball_nba"]),
    regions: list("REGIONS", ["us"]),
    markets: list("MARKETS", marketMode === "props" ? ["player_points", "player_rebounds", "player_assists"] : ["h2h"]),
    books: list("BOOKS"),
    marketMode,
    maxEvents: num("MAX_EVENTS", 0),
    engineMode,
    minEv: num("MIN_EV", 0.02),

    minEdge: num("MIN_EDGE", 0.01),
    maxUnit: num("MAX_UNIT", 100),
    bankroll: num("BANKROLL", 1000),
    maxBookExposure: num("MAX_BOOK_EXPOSURE", 500),
    maxDailyStake: num("MAX_DAILY_STAKE", 2000),
    maxDailyLoss: num("MAX_DAILY_LOSS", 200),
    pollMs: num("POLL_MS", 15000),

    executor,
    priceTolerance: num("PRICE_TOLERANCE", 0.02),
    killSwitchFile: process.env.KILL_SWITCH_FILE ?? "STOP",

    telegramBotToken: process.env.TELEGRAM_BOT_TOKEN || undefined,
    telegramChatId: process.env.TELEGRAM_CHAT_ID || undefined,
    webhookUrl: process.env.WEBHOOK_URL || undefined,

    dbPath: process.env.DB_PATH ?? "data/arbitrage.sqlite",
  };
}

/** Validate that live placement requirements are present; throws with guidance. */
export function assertRunnable(cfg: Config): void {
  if (!cfg.oddsApiKey) {
    throw new Error(
      "ODDS_API_KEY is not set. Copy .env.example to .env and add a key from https://the-odds-api.com/",
    );
  }
}
