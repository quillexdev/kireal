import { expect, test } from "vitest";
import { forbiddenIn, fromTestNetworksIn, notEnglishIn, unreviewedIn, withoutNames } from "./words.ts";

test("finds forbidden words as words, in any case, and shows their sentence", () => {
  const texts = [
    "Fine. This was audited. Fine too.",
    "Not Audited",
    "A Beta version",
    "TODO",
    "a risk-free sale",
    "Ruggedness",
  ];
  expect(forbiddenIn(texts)).toEqual([
    "This was audited.",
    "Not Audited",
    "A Beta version",
    "TODO",
    "a risk-free sale",
  ]);
  expect(forbiddenIn(["An audit is a review.", "The alphabet", "It is unguaranteed"])).toEqual([]);
});

test("words that need a look fail until somebody has looked", () => {
  const texts = ["Selling 100% would get 5 ETH.", "This is safe.", "It takes 5,100% of it.", "Safety first"];
  expect(unreviewedIn(texts, [])).toEqual(["Selling 100% would get 5 ETH.", "This is safe."]);
  const reviewed = [{ text: /^Selling 100% would get/, reason: "a size" }];
  expect(unreviewedIn(texts, reviewed)).toEqual(["This is safe."]);
});

test("knows English from other languages, but not by numbers and signs", () => {
  expect(notEnglishIn(["1,234.5 ETH at 0xabc… ≤ 5 × 10⁻³, that's “it”", "Café"])).toEqual(["Café"]);
  expect(notEnglishIn(["Laporan ini tidak ada", "Data is loading", "日本", "Цена"])).toEqual([
    "Laporan ini tidak ada",
    "日本",
    "Цена",
  ]);
});

test("leaves out names of tokens, but only whole ones", () => {
  expect(withoutNames("Selling 5 SCAM of SCAMMER (日本) for A", ["SCAM", "日本", "A"])).toBe(
    "Selling 5 … of SCAMMER (…) for …",
  );
  expect(withoutNames("a+b costs $1", ["a+b", "$1"])).toBe("… costs …");
  expect(withoutNames("text", [])).toBe("text");
});

test("knows what belongs to the networks for tests", () => {
  const [mine, theirs, both] = ["a1", "b2", "c3"].map((part) => `0x${part.repeat(20)}`);
  const environments = {
    rehearsal: { treasury: mine, weth: both },
    staging: { wallets: [theirs] },
    production: { weth: both },
  };
  const find = (text: string) => fromTestNetworksIn(text, environments);
  expect(find(`Robinhood Chain Testnet, ID 46630, ${mine?.toUpperCase()}`)).toEqual([
    "the word testnet",
    "the number 46630",
    mine,
  ]);
  expect(find(`${theirs} and ${both}`)).toEqual([theirs]);
  expect(find("0x46630abc, 146630 and Robinhood Chain")).toEqual([]);
});
