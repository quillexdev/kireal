/** A longer symbol doesn't fit next to an address. */
const LONGEST = 12;

/**
 * A token's symbol as far as the fonts of the pictures can draw it, or null. next/og would fetch every other letter and
 * emoji from other servers. Leaving out single letters isn't an answer: the rest could look like the name of another
 * token.
 */
export function drawableSymbol(symbol: string | null): string | null {
  if (!symbol || !/^[\x20-\x7e\xc0-\xff]+$/.test(symbol)) return null;
  return symbol.length > LONGEST ? `${symbol.slice(0, LONGEST - 2)}…` : symbol;
}

/** Holds the place of the symbol until the sentences are apart. A symbol can contain anything, also a full stop. */
export const PLACE = "\u0000";

/** The first sentence of an answer and the rest of it, which can be empty. */
export function linesOf(answer: string, symbol: string | null): readonly [string, string] {
  const end = answer.indexOf(". ");
  // A shortened symbol at the end of a sentence brings its own dots.
  const fill = (line: string) => line.replaceAll(PLACE, () => drawableSymbol(symbol) ?? "tokens").replaceAll("….", "…");
  return end < 0 ? [fill(answer), ""] : [fill(answer.slice(0, end + 1)), fill(answer.slice(end + 2))];
}
