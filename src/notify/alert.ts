/**
 * Notifications. Always logs to console; optionally mirrors to Telegram and/or a
 * Discord/Slack-style incoming webhook. Failures to notify never crash the loop.
 */
import type { Config } from "../config.js";
import type { ArbOpportunity } from "../engine/arbitrage.js";

export class Notifier {
  constructor(private readonly cfg: Config) {}

  async arbFound(arb: ArbOpportunity): Promise<void> {
    await this.send(this.formatArb(arb));
  }

  async info(msg: string): Promise<void> {
    await this.send(msg);
  }

  async warn(msg: string): Promise<void> {
    await this.send(`⚠️ ${msg}`);
  }

  formatArb(arb: ArbOpportunity): string {
    const who = arb.player ? ` — ${arb.player} ${arb.line ?? ""}` : "";
    const legs = arb.legs
      .map(
        (l) =>
          `  • ${l.outcome} @ ${l.book} ${fmtAmerican(l.american)} ` +
          `(dec ${l.decimal.toFixed(2)}) → stake $${l.stake.toFixed(2)}`,
      )
      .join("\n");

    if (arb.kind === "ev") {
      const fair = arb.fairProb !== undefined ? ` · fair ${(arb.fairProb * 100).toFixed(1)}%` : "";
      return (
        `📈 +EV ${(arb.roi * 100).toFixed(2)}%  ${arb.matchup} [${arb.marketKey}]${who}${fair}\n` +
        `${legs}\n` +
        `  stake $${arb.totalStake.toFixed(2)} → EXPECTED profit $${arb.profit.toFixed(2)} (not guaranteed)`
      );
    }

    return (
      `💰 ARB ${(arb.roi * 100).toFixed(2)}%  ${arb.matchup} [${arb.marketKey}]${who}\n` +
      `${legs}\n` +
      `  total $${arb.totalStake.toFixed(2)} → guaranteed $${arb.guaranteedReturn.toFixed(
        2,
      )} (profit $${arb.profit.toFixed(2)})`
    );
  }

  private async send(text: string): Promise<void> {
    // Console is the source of truth.
    console.log(text);

    const jobs: Promise<unknown>[] = [];
    if (this.cfg.telegramBotToken && this.cfg.telegramChatId) {
      jobs.push(this.sendTelegram(text));
    }
    if (this.cfg.webhookUrl) {
      jobs.push(this.sendWebhook(text));
    }
    await Promise.allSettled(jobs);
  }

  private async sendTelegram(text: string): Promise<void> {
    const url = `https://api.telegram.org/bot${this.cfg.telegramBotToken}/sendMessage`;
    try {
      await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ chat_id: this.cfg.telegramChatId, text }),
      });
    } catch (err) {
      console.error("Telegram notify failed:", (err as Error).message);
    }
  }

  private async sendWebhook(text: string): Promise<void> {
    try {
      await fetch(this.cfg.webhookUrl!, {
        method: "POST",
        headers: { "content-type": "application/json" },
        // "content" works for Discord; "text" for Slack. Send both keys.
        body: JSON.stringify({ content: text, text }),
      });
    } catch (err) {
      console.error("Webhook notify failed:", (err as Error).message);
    }
  }
}

function fmtAmerican(a?: number): string {
  if (a === undefined) return "";
  return a > 0 ? `+${a}` : `${a}`;
}
