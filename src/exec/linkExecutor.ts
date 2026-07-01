/**
 * Deep-link (semi-automatic) executor. This is the realistic answer to "place the bet
 * for me with the link": it does NOT place anything itself. For each leg it surfaces the
 * book's pre-filled bet-slip deep link (from The Odds API includeLinks=true) so you tap
 * once to open the slip already loaded with the selection, then enter stake and confirm.
 *
 * Why this and not full auto: US books have no betting API, and their share/deep links
 * neither lock odds nor let a script click "Place Bet" through GeoComply + anti-bot +
 * MFA + CAPTCHA. Human-in-the-loop is the honest ceiling — especially for player props,
 * which move fast, carry low limits, and are the first thing books limit arbers on.
 *
 * Because both legs are handed to you together and nothing fires until you act, there is
 * no half-filled-leg exposure — the loop records these as "staged".
 */
import type { BetRequest, BetResult, Executor } from "./executor.js";

export class LinkExecutor implements Executor {
  readonly kind = "link";

  async placeLeg(req: BetRequest): Promise<BetResult> {
    const { leg } = req;
    const link = leg.link;
    const stake = leg.stake.toFixed(2);
    if (!link) {
      return {
        ok: true,
        manual: true,
        filledStake: leg.stake,
        message: `[link] stake $${stake} on ${leg.outcome} ${leg.book} — NO deep link on feed; open ${leg.book} and place manually`,
      };
    }
    return {
      ok: true,
      manual: true,
      filledStake: leg.stake,
      link,
      message: `[link] stake $${stake} on ${leg.outcome} @ ${leg.book} → open slip: ${link}`,
    };
  }
}
