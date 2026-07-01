/**
 * Player-name normalization for cross-book prop matching. Books spell the same player
 * differently ("Jayson Tatum", "Tatum, Jayson", "Jayson Tatum Jr.", "Jájson  Tatum"),
 * and a naive exact-string match silently misses those as separate players — which
 * quietly kills prop arbitrage. normalizePlayer collapses the common variants to one
 * canonical key used for grouping.
 *
 * Pure, no I/O, exhaustively unit-tested.
 */

const SUFFIXES = new Set(["jr", "sr", "ii", "iii", "iv", "v"]);

/**
 * Canonical key for a player name: handles "Last, First" ordering, diacritics, case,
 * punctuation (periods, apostrophes, hyphens), and trailing generational suffixes.
 * "Shai Gilgeous-Alexander" → "shai gilgeous alexander".
 */
export function normalizePlayer(name: string): string {
  let s = name.trim();

  // "Last, First" → "First Last"
  const comma = s.indexOf(",");
  if (comma > -1) {
    const last = s.slice(0, comma).trim();
    const first = s.slice(comma + 1).trim();
    if (first) s = `${first} ${last}`;
  }

  // Strip diacritics, lowercase, punctuation → spaces.
  s = s.normalize("NFD").replace(/[̀-ͯ]/g, "");
  s = s.toLowerCase().replace(/[^a-z0-9]+/g, " ");

  let tokens = s.split(/\s+/).filter(Boolean);
  // Drop only TRAILING suffix tokens (never strip a name token mid-string).
  while (tokens.length > 1 && SUFFIXES.has(tokens[tokens.length - 1]!)) tokens.pop();

  return tokens.join(" ");
}

/**
 * Looser fallback key: first-initial + last name ("j tatum"). Useful when one book only
 * publishes an initial ("J. Tatum") — but riskier (two players sharing a last name and
 * first initial collide), so it is NOT used for grouping by default; exposed for opt-in
 * fuzzy matching.
 */
export function loosePlayerKey(name: string): string {
  const tokens = normalizePlayer(name).split(" ").filter(Boolean);
  if (tokens.length < 2) return tokens.join(" ");
  const first = tokens[0]!;
  const last = tokens[tokens.length - 1]!;
  return `${first[0]} ${last}`;
}
