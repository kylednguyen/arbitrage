/**
 * SQLite persistence (better-sqlite3, synchronous). Holds the audit trail of detected
 * arbs and every placement attempt, and answers the exposure/dedup/daily-cap questions
 * the guardrails need.
 *
 * Exposure note: without bet settlement feeds we approximate "open exposure" as the
 * amount staked today per book. That is a deliberately conservative brake, not an
 * accounting ledger.
 */
import Database from "better-sqlite3";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import type { ArbOpportunity } from "../engine/arbitrage.js";

export type PlacementStatus = "dry-run" | "placed" | "failed" | "exposed" | "staged";

export interface PlacementRow {
  ts: number;
  arbKey: string;
  eventId: string;
  book: string;
  outcome: string;
  decimal: number;
  stake: number;
  status: PlacementStatus;
  executor: string;
  payout: number;
  note?: string;
}

export class Store {
  private readonly db: Database.Database;

  constructor(dbPath: string) {
    if (dbPath !== ":memory:") mkdirSync(dirname(dbPath), { recursive: true });
    this.db = new Database(dbPath);
    this.db.pragma("journal_mode = WAL");
    this.migrate();
  }

  private migrate(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS arbs (
        key         TEXT PRIMARY KEY,
        first_seen  INTEGER NOT NULL,
        last_seen   INTEGER NOT NULL,
        acted       INTEGER NOT NULL DEFAULT 0,
        roi         REAL NOT NULL,
        profit      REAL NOT NULL,
        matchup     TEXT NOT NULL,
        json        TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS placements (
        id        INTEGER PRIMARY KEY AUTOINCREMENT,
        ts        INTEGER NOT NULL,
        arb_key   TEXT NOT NULL,
        event_id  TEXT NOT NULL,
        book      TEXT NOT NULL,
        outcome   TEXT NOT NULL,
        decimal   REAL NOT NULL,
        stake     REAL NOT NULL,
        status    TEXT NOT NULL,
        executor  TEXT NOT NULL,
        payout    REAL NOT NULL,
        note      TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_placements_ts ON placements(ts);
      CREATE INDEX IF NOT EXISTS idx_placements_book ON placements(book);
    `);
  }

  /** Upsert a detected arb; returns whether it has already been acted on. */
  recordArbSeen(arb: ArbOpportunity, now: number): { alreadyActed: boolean } {
    const existing = this.db
      .prepare(`SELECT acted FROM arbs WHERE key = ?`)
      .get(arb.key) as { acted: number } | undefined;

    if (existing) {
      this.db.prepare(`UPDATE arbs SET last_seen = ? WHERE key = ?`).run(now, arb.key);
      return { alreadyActed: existing.acted === 1 };
    }
    this.db
      .prepare(
        `INSERT INTO arbs (key, first_seen, last_seen, acted, roi, profit, matchup, json)
         VALUES (?, ?, ?, 0, ?, ?, ?, ?)`,
      )
      .run(arb.key, now, now, arb.roi, arb.profit, arb.matchup, JSON.stringify(arb));
    return { alreadyActed: false };
  }

  markActed(arbKey: string): void {
    this.db.prepare(`UPDATE arbs SET acted = 1 WHERE key = ?`).run(arbKey);
  }

  recordPlacement(row: PlacementRow): void {
    this.db
      .prepare(
        `INSERT INTO placements
           (ts, arb_key, event_id, book, outcome, decimal, stake, status, executor, payout, note)
         VALUES (@ts, @arbKey, @eventId, @book, @outcome, @decimal, @stake, @status, @executor, @payout, @note)`,
      )
      .run({ note: null, ...row });
  }

  /** Total staked today (local day, from midnight). Used for the daily-stake cap. */
  dailyStake(now: number): number {
    const start = startOfDay(now);
    const r = this.db
      .prepare(
        `SELECT COALESCE(SUM(stake), 0) AS s FROM placements
         WHERE ts >= ? AND status IN ('placed', 'dry-run', 'exposed')`,
      )
      .get(start) as { s: number };
    return r.s;
  }

  /** Amount left stranded today by half-filled two-leg bets (realized risk). */
  exposedToday(now: number): number {
    const start = startOfDay(now);
    const r = this.db
      .prepare(
        `SELECT COALESCE(SUM(stake), 0) AS s FROM placements
         WHERE ts >= ? AND status = 'exposed'`,
      )
      .get(start) as { s: number };
    return r.s;
  }

  /** Approximate open exposure on a book = amount staked there today. */
  bookExposure(book: string, now: number): number {
    const start = startOfDay(now);
    const r = this.db
      .prepare(
        `SELECT COALESCE(SUM(stake), 0) AS s FROM placements
         WHERE book = ? AND ts >= ? AND status IN ('placed', 'dry-run', 'exposed')`,
      )
      .get(book, start) as { s: number };
    return r.s;
  }

  close(): void {
    this.db.close();
  }
}

function startOfDay(now: number): number {
  const d = new Date(now);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}
