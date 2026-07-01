import { describe, it, expect } from "vitest";
import { normalizePlayer, loosePlayerKey } from "../src/engine/players.js";

describe("normalizePlayer", () => {
  it("collapses case, punctuation, and whitespace", () => {
    expect(normalizePlayer("Jayson Tatum")).toBe("jayson tatum");
    expect(normalizePlayer("  Jayson   Tatum ")).toBe("jayson tatum");
    expect(normalizePlayer("Shai Gilgeous-Alexander")).toBe("shai gilgeous alexander");
    expect(normalizePlayer("De'Aaron Fox")).toBe("de aaron fox");
  });

  it("reorders 'Last, First'", () => {
    expect(normalizePlayer("Tatum, Jayson")).toBe("jayson tatum");
    expect(normalizePlayer("Gilgeous-Alexander, Shai")).toBe("shai gilgeous alexander");
  });

  it("strips trailing generational suffixes only", () => {
    expect(normalizePlayer("Jaren Jackson Jr.")).toBe("jaren jackson");
    expect(normalizePlayer("Gary Trent Jr")).toBe("gary trent");
    expect(normalizePlayer("Otto Porter II")).toBe("otto porter");
    // a mid-name token that looks like a suffix is NOT stripped
    expect(normalizePlayer("Vince Carter")).toBe("vince carter");
  });

  it("strips diacritics", () => {
    expect(normalizePlayer("Nikola Jokić")).toBe("nikola jokic");
    expect(normalizePlayer("Luka Dončić")).toBe("luka doncic");
  });

  it("makes cross-book spelling variants converge", () => {
    const forms = ["Jayson Tatum", "Tatum, Jayson", "JAYSON TATUM", "Jayson  Tatum"];
    const keys = new Set(forms.map(normalizePlayer));
    expect(keys.size).toBe(1);
  });
});

describe("loosePlayerKey", () => {
  it("is first-initial + last name", () => {
    expect(loosePlayerKey("Jayson Tatum")).toBe("j tatum");
    expect(loosePlayerKey("Tatum, Jayson")).toBe("j tatum");
  });
});
