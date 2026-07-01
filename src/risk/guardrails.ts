/**
 * Risk guardrails. Every arb must clear these before a single leg is placed. Fail
 * closed: if a check is uncertain, block. Placement only happens through here.
 */
import { existsSync } from "node:fs";
import type { Config } from "../config.js";
import type { ArbOpportunity } from "../engine/arbitrage.js";
import type { Store } from "../store/db.js";

export interface GuardDecision {
  allow: boolean;
  reason: string;
  /** Total stake permitted (may be scaled down from arb.totalStake). */
  cappedStake: number;
}

export class Guardrails {
  constructor(
    private readonly cfg: Config,
    private readonly store: Store,
  ) {}

  /** Hard stop: presence of the kill-switch file halts all placement immediately. */
  killed(): boolean {
    return existsSync(this.cfg.killSwitchFile);
  }

  /**
   * Evaluate one arb against every cap. `now` is passed in so the whole loop shares one
   * clock (and so it's testable). Does NOT mutate state — recording happens on placement.
   */
  evaluate(arb: ArbOpportunity, now: number): GuardDecision {
    if (this.killed()) {
      return { allow: false, reason: `kill switch (${this.cfg.killSwitchFile}) present`, cappedStake: 0 };
    }

    // Dedup: never fire the same opportunity twice.
    const { alreadyActed } = this.store.recordArbSeen(arb, now);
    if (alreadyActed) {
      return { allow: false, reason: "already acted on this arb", cappedStake: 0 };
    }

    // Per-bet cap.
    let cap = Math.min(arb.totalStake, this.cfg.maxUnit);

    // Daily stake cap.
    const dailyRemaining = this.cfg.maxDailyStake - this.store.dailyStake(now);
    if (dailyRemaining <= 0) {
      return { allow: false, reason: "daily stake cap reached", cappedStake: 0 };
    }
    cap = Math.min(cap, dailyRemaining);

    // Daily loss brake (exposure from half-filled legs counts as realized risk).
    if (this.store.exposedToday(now) >= this.cfg.maxDailyLoss) {
      return { allow: false, reason: "daily loss/exposure brake tripped", cappedStake: 0 };
    }

    // Per-book exposure cap — check every book this arb would touch.
    for (const leg of arb.legs) {
      const remaining = this.cfg.maxBookExposure - this.store.bookExposure(leg.book, now);
      if (remaining <= 0) {
        return { allow: false, reason: `book exposure cap reached on ${leg.book}`, cappedStake: 0 };
      }
      // The leg's share of stake can't exceed that book's remaining room. Scale the whole
      // bet down proportionally if any single book is the binding constraint.
      const legFraction = leg.stake / arb.totalStake;
      cap = Math.min(cap, remaining / legFraction);
    }

    // Bankroll ceiling on total open exposure across all books today.
    const openTotal = this.totalOpenExposure(now);
    const bankrollRemaining = this.cfg.bankroll - openTotal;
    if (bankrollRemaining <= 0) {
      return { allow: false, reason: "bankroll ceiling reached", cappedStake: 0 };
    }
    cap = Math.min(cap, bankrollRemaining);

    if (cap < 1) {
      return { allow: false, reason: "capped stake below $1 minimum", cappedStake: 0 };
    }

    return { allow: true, reason: "ok", cappedStake: round2(cap) };
  }

  private totalOpenExposure(now: number): number {
    // Sum today's staked amount across the configured books.
    const books = this.cfg.books.length ? this.cfg.books : [];
    if (books.length === 0) return this.store.dailyStake(now);
    return books.reduce((acc, b) => acc + this.store.bookExposure(b, now), 0);
  }
}

function round2(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}
