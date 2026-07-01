/**
 * Default executor: simulates placement. Never touches a real sportsbook. Assumes the
 * detected price is available (no slippage) so you can validate the full pipeline —
 * sizing, guardrails, exposure tracking, logging — with zero financial risk.
 */
import type { BetRequest, BetResult, Executor } from "./executor.js";

export class DryRunExecutor implements Executor {
  readonly kind = "dry-run";

  async placeLeg(req: BetRequest): Promise<BetResult> {
    const { leg } = req;
    return {
      ok: true,
      filledDecimal: leg.decimal,
      filledStake: leg.stake,
      message: `[dry-run] would place $${leg.stake.toFixed(2)} on ${leg.outcome} @ ${leg.book} (dec ${leg.decimal.toFixed(2)})`,
    };
  }
}
