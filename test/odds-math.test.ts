import { describe, it, expect } from "vitest";
import {
  americanToDecimal,
  decimalToAmerican,
  decimalToImplied,
  americanToImplied,
  bookSum,
} from "../src/engine/odds-math.js";

describe("americanToDecimal", () => {
  it("converts positive American odds", () => {
    expect(americanToDecimal(110)).toBeCloseTo(2.1, 10);
    expect(americanToDecimal(120)).toBeCloseTo(2.2, 10);
    expect(americanToDecimal(100)).toBeCloseTo(2.0, 10);
  });

  it("converts negative American odds", () => {
    expect(americanToDecimal(-150)).toBeCloseTo(1.6667, 3);
    expect(americanToDecimal(-110)).toBeCloseTo(1.9091, 3);
  });

  it("rejects invalid input", () => {
    expect(() => americanToDecimal(0)).toThrow();
    expect(() => americanToDecimal(NaN)).toThrow();
  });
});

describe("decimalToAmerican (round-trip)", () => {
  it("inverts americanToDecimal", () => {
    for (const a of [110, 120, 100, 250, -110, -150, -200]) {
      expect(decimalToAmerican(americanToDecimal(a))).toBe(a);
    }
  });

  it("rejects invalid decimals", () => {
    expect(() => decimalToAmerican(1)).toThrow();
    expect(() => decimalToAmerican(0.5)).toThrow();
  });
});

describe("implied probability", () => {
  it("is 1/decimal", () => {
    expect(decimalToImplied(2.0)).toBeCloseTo(0.5, 10);
    expect(americanToImplied(110)).toBeCloseTo(1 / 2.1, 10);
  });

  it("sums above 1 for a vigged single-book market", () => {
    // -110 / -110 is the classic ~4.5% hold.
    const sum = bookSum([americanToDecimal(-110), americanToDecimal(-110)]);
    expect(sum).toBeGreaterThan(1);
    expect(sum).toBeCloseTo(1.0476, 3);
  });

  it("sums below 1 for a cross-book arbitrage", () => {
    // +110 on one book, +120 on the opposite outcome at another.
    const sum = bookSum([americanToDecimal(110), americanToDecimal(120)]);
    expect(sum).toBeLessThan(1);
    expect(sum).toBeCloseTo(0.9307, 3);
  });
});
