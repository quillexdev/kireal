import { describe, expect, it } from "vitest";
import { drawableNote, drawableSymbol, linesOf, PLACE } from "./text";

describe("drawableSymbol", () => {
  it("keeps what the fonts can draw", () => {
    for (const symbol of ["KITE", "$x", "Café", "A. B", "TWELVE CHARS"]) expect(drawableSymbol(symbol)).toBe(symbol);
  });

  it("cuts a long symbol", () => {
    expect(drawableSymbol("SUPERCALIFRAGILISTIC")).toBe("SUPERCALIF…");
  });

  it("gives up on everything else, and never on a part of it", () => {
    // Chinese, Arabic, an emoji, a Cyrillic letter that looks like a Latin one, and an accent without its letter.
    for (const symbol of ["龙", "عملة", "🚀MOON", "K\u0406TE", "q\u0301", "", null])
      expect(drawableSymbol(symbol)).toBeNull();
  });
});

describe("drawableNote", () => {
  it("keeps a correction that has room, with the signs that people use", () => {
    for (const note of ["One pool was counted twice. It's 2.1%, not 4%.", "The pool’s fee – “dynamic” – was wrong…"])
      expect(drawableNote(note)).toBe(note);
  });

  it("cuts a long one between two words", () => {
    const words = Array.from({ length: 60 }, (_, i) => `word${i}`).join(", ");
    const note = drawableNote(words);
    expect(note.length).toBeLessThanOrEqual(225);
    expect(note).toMatch(/^word0, .*word\d+…$/);
    expect(words.startsWith(`${note.slice(0, -1)}, `)).toBe(true);
    expect(drawableNote("x".repeat(300))).toBe(`${"x".repeat(225)}…`);
  });

  it("leads to the page if the fonts don't have all letters", () => {
    for (const note of ["Zwei Pools fehlten → 3%", "один пул", "ok 👍"])
      expect(drawableNote(note)).toBe("Its page says what was wrong.");
  });
});

describe("linesOf", () => {
  const answer = `If all 1.5M ${PLACE} went, sellers would get 2.5 ETH. That's 3.1% of it. The pools run dry after 1 ${PLACE}.`;

  it("splits after the first sentence, whatever the symbol contains", () => {
    expect(linesOf(answer, "A. B")).toEqual([
      "If all 1.5M A. B went, sellers would get 2.5 ETH.",
      "That's 3.1% of it. The pools run dry after 1 A. B.",
    ]);
  });

  it("takes a symbol as it is, also if it means something in a replacement", () => {
    expect(linesOf(`1 ${PLACE}.`, "$&$1")).toEqual(["1 $&$1.", ""]);
  });

  it("puts no full stop behind the dots of a shortened symbol", () => {
    expect(linesOf(answer, "SUPERCALIFRAGILISTIC")).toEqual([
      "If all 1.5M SUPERCALIF… went, sellers would get 2.5 ETH.",
      "That's 3.1% of it. The pools run dry after 1 SUPERCALIF…",
    ]);
  });

  it("speaks of tokens if the symbol can't be drawn", () => {
    expect(linesOf(answer, "🚀")[0]).toBe("If all 1.5M tokens went, sellers would get 2.5 ETH.");
  });
});
