import type { Reviewed } from "./words.ts";

/**
 * Sentences with "demo", "sample", "safe", "secure" or "100%" that somebody has read and found right. Anything else
 * with one of these words fails the suite. Whoever adds a line has seen the sentence where it stands.
 */
export const REVIEWED: readonly Reviewed[] = [
  { text: /^100%$/, reason: "A mark on a scale of sale sizes" },
  { text: /^100% of what can be sold · /, reason: "The chosen size, next to the slider" },
  { text: /^Selling 100%, or .+, would get /, reason: "What a sale of everything would get" },
  { text: /^No pool would quote a sale of 100%\.$/, reason: "The same, if it's too much for the pools" },
  { text: /^That's 100% of its .+ face value\.$|: 100% of face value$/, reason: "A measured share, which can be all" },
  { text: / 100%, freed by the schedule$/, reason: "A lock that has vested completely" },
  { text: /^Pools, and what each one takes of a sale of 100%$/, reason: "The name of a table, for the chosen size" },
  { text: /^Pools with a hook, and what the quoter says about a sale of 100%$/, reason: "The same for other pools" },
  { text: /^(?:Takes of a 100% sale|Quote for 100%)$/, reason: "Columns of these tables" },
  {
    text: /^For a sale of 100%, a pool with a hook pays more than these pools together\.$/,
    reason: "Which pools give the exit value of the chosen size",
  },
  {
    text: /^The exit value of a 100% sale is (?:what these pools pay together|the quote for 0x[\da-f]{4}…[\da-f]{4})\.$/,
    reason: "The same",
  },
  { text: /^Eight sales, from 0\.1% to 100% of what can be sold$/, reason: "The sizes that a report has" },
  {
    text: /^So each report computes eight sales: 0\.1%, .+ and 100% of the sellable supply\.$/,
    reason: "The same sizes",
  },
  { text: /^Its fee is 100%, so a seller would get nothing$/, reason: "Why such a pool is left out" },
  { text: /^The fee has to be below 100%\.$/, reason: "The limit of a field in the Curve lab" },
];

/** Texts in the scripts that nobody ever sees on a page. */
export const NOT_SHOWN: readonly Reviewed[] = [
  { text: /\bexperimental[._]|^experimental-edge$/, reason: "Next.js talks to programmers about its own settings" },
  { text: /^https:\/\/(?:тест|a#б)$/, reason: "Next.js tries out how an old browser reads URLs" },
  { text: / methods (?:are not )?guaranteed to be available /, reason: "wagmi explains itself to programmers" },
  { text: /^invalid endo: expected "beta"/, reason: "The curve library checks its own settings" },
  { text: /^["`] is not in safe ?$/, reason: "viem refuses a number that JavaScript can't hold" },
  { text: /^; samesite=lax; secure$/, reason: "A property of the cookie for the theme" },
  { text: /^rattle-safe$/, reason: "The API's name for one of the ways to build an engine" },
];
