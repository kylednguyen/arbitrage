/**
 * ⚠️  RETAIL BROWSER EXECUTOR — OPT-IN, HIGH RISK. READ BEFORE ENABLING.
 *
 * US retail sportsbooks (DraftKings / FanDuel / BetMGM) expose NO betting API. The only
 * way to place programmatically is to drive their real website with a browser. Doing so:
 *   • Violates their Terms of Service.
 *   • Is defended against with anti-bot fingerprinting, MFA, CAPTCHAs, and GeoComply
 *     geolocation — automation is detectable and gets accounts limited or banned.
 *   • Risks REAL money: a leg can fill at a moved line, or one leg fills while the other
 *     is rejected, leaving you exposed rather than arbed.
 *
 * You operate this at your own discretion and legal/financial risk. It is intentionally
 * built with brakes:
 *   1. Selectors are per-book and volatile — you MUST fill them in for your account/UI.
 *   2. It runs in OBSERVE mode by default: it reaches the bet slip and reads back the
 *      live price but DOES NOT submit. Submitting requires ALLOW_SUBMIT=yes-i-understand.
 *   3. It aborts a leg if the live slip price drifts worse than `priceTolerance`.
 *
 * Recommended path: prove the engine in dry-run (Phases 1–4). Then run this in observe
 * mode. Then place a single small-stake leg manually-confirmed before enabling full auto.
 */
import { mkdirSync } from "node:fs";
import type { BetRequest, BetResult, Executor } from "./executor.js";

// Playwright types are only needed when this executor is actually used; import lazily so
// the app runs (and dry-run works) without Playwright browsers installed.
type Browser = import("playwright").Browser;
type BrowserContext = import("playwright").BrowserContext;
type Page = import("playwright").Page;

export interface RetailBrowserOptions {
  /** Which books this executor knows how to drive. */
  books: string[];
  /** Directory holding a persisted, already-logged-in browser profile per book. */
  sessionDir: string;
  /** Where to drop confirmation screenshots. */
  receiptDir: string;
  /** Actually click submit? Requires ALLOW_SUBMIT=yes-i-understand. Default false. */
  allowSubmit: boolean;
  /** Run non-headless so you can watch / solve CAPTCHAs. */
  headed: boolean;
}

/** A per-book automation flow. Returns the live price it read off the slip. */
export interface BookFlow {
  /**
   * Navigate to the event, select the outcome, enter the stake, and return the live
   * decimal price shown on the slip WITHOUT submitting. Throw to abort the leg.
   */
  stageBet(page: Page, req: BetRequest): Promise<{ liveDecimal: number }>;
  /** Click the final confirm button and wait for the receipt. */
  submit(page: Page): Promise<void>;
}

export class RetailBrowserExecutor implements Executor {
  readonly kind = "retail-browser";
  private browser: Browser | null = null;
  private contexts = new Map<string, BrowserContext>();
  private flows = new Map<string, BookFlow>();

  constructor(private readonly opts: RetailBrowserOptions) {
    mkdirSync(opts.sessionDir, { recursive: true });
    mkdirSync(opts.receiptDir, { recursive: true });
    // Register the stub flows. Fill these in for your books before real use.
    for (const book of opts.books) {
      this.flows.set(book, makeStubFlow(book));
    }
  }

  /** Override a book's flow with your own selectors. */
  registerFlow(book: string, flow: BookFlow): void {
    this.flows.set(book, flow);
  }

  private async ensureBrowser(): Promise<Browser> {
    if (this.browser) return this.browser;
    let chromium;
    try {
      ({ chromium } = await import("playwright"));
    } catch {
      throw new Error(
        "Playwright is not installed. Run: npm i playwright && npx playwright install chromium",
      );
    }
    this.browser = await chromium.launch({ headless: !this.opts.headed });
    return this.browser;
  }

  private async contextFor(book: string): Promise<BrowserContext> {
    let ctx = this.contexts.get(book);
    if (ctx) return ctx;
    const { chromium } = await import("playwright");
    // Persistent context keeps you logged in between runs.
    ctx = await chromium.launchPersistentContext(`${this.opts.sessionDir}/${book}`, {
      headless: !this.opts.headed,
    });
    this.contexts.set(book, ctx);
    return ctx;
  }

  async placeLeg(req: BetRequest): Promise<BetResult> {
    const flow = this.flows.get(req.leg.book);
    if (!flow) {
      return { ok: false, message: `No automation flow registered for ${req.leg.book}` };
    }

    await this.ensureBrowser();
    const ctx = await this.contextFor(req.leg.book);
    const page = ctx.pages()[0] ?? (await ctx.newPage());

    try {
      const { liveDecimal } = await flow.stageBet(page, req);

      // Abort if the price moved against us beyond tolerance.
      const drift = (req.leg.decimal - liveDecimal) / req.leg.decimal;
      if (drift > req.priceTolerance) {
        return {
          ok: false,
          filledDecimal: liveDecimal,
          message:
            `price drift ${(drift * 100).toFixed(2)}% > tol ${(req.priceTolerance * 100).toFixed(
              2,
            )}% ` + `(wanted ${req.leg.decimal.toFixed(2)}, live ${liveDecimal.toFixed(2)}) — aborted`,
        };
      }

      if (!this.opts.allowSubmit) {
        return {
          ok: false,
          filledDecimal: liveDecimal,
          message: `[observe] staged $${req.leg.stake.toFixed(2)} on ${req.leg.outcome} @ ${req.leg.book} at live ${liveDecimal.toFixed(2)}; NOT submitted (ALLOW_SUBMIT off)`,
        };
      }

      await flow.submit(page);
      const receipt = `${this.opts.receiptDir}/${req.arbKey.replace(/[^\w.-]/g, "_")}_${req.leg.book}.png`;
      await page.screenshot({ path: receipt }).catch(() => {});

      return {
        ok: true,
        filledDecimal: liveDecimal,
        filledStake: req.leg.stake,
        message: `placed $${req.leg.stake.toFixed(2)} on ${req.leg.outcome} @ ${req.leg.book}`,
        receipt,
      };
    } catch (err) {
      return { ok: false, message: `placeLeg failed on ${req.leg.book}: ${(err as Error).message}` };
    }
  }

  async close(): Promise<void> {
    for (const ctx of this.contexts.values()) await ctx.close().catch(() => {});
    await this.browser?.close().catch(() => {});
  }
}

/**
 * Placeholder flow. Real books need real selectors, which change often and differ per
 * account/region. This throws so nobody accidentally runs "live" against a stub.
 */
function makeStubFlow(book: string): BookFlow {
  return {
    async stageBet() {
      throw new Error(
        `BookFlow for "${book}" is a stub. Implement stageBet()/submit() with the current ` +
          `selectors for your logged-in ${book} session before using retail-browser mode.`,
      );
    },
    async submit() {
      throw new Error(`BookFlow.submit for "${book}" is not implemented.`);
    },
  };
}
