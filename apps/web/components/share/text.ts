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

/** It takes three lines, together with the words before it. */
const LONGEST_NOTE = 225;

/**
 * What a picture says about a correction: as much of it as there is room for. The fonts also have the signs that people
 * use in a sentence, but whoever writes a correction may use others too.
 */
export function drawableNote(text: string): string {
  if (!/^[\x20-\x7e\xc0-\xff\u2013\u2014\u2018\u2019\u201c\u201d\u2026\u20ac]+$/.test(text))
    return "Its page says what was wrong.";
  if (text.length <= LONGEST_NOTE) return text;
  const words = text.slice(0, LONGEST_NOTE).split(" ");
  return `${(words.length > 1 ? words.slice(0, -1) : words).join(" ").replace(/[\s,.;:]+$/, "")}…`;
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
