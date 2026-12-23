import type { ApiCode } from "@kireal/engine";

/** What went wrong, from the API or on the way to it. */
export class ApiError extends Error {
  constructor(
    readonly code: ApiCode,
    readonly status: number,
    /** The API's name for this one answer. Null if it never got that far. */
    readonly requestId: string | null,
    readonly retryAfter: number | null = null,
    /** With NO_POOLS: the token's Uniswap v2 pair, if it has one. */
    readonly v2Pair: string | null = null,
    /** The API's own words. */
    readonly said: string | null = null,
  ) {
    super(code);
    this.name = "ApiError";
  }
}

// docs/08 section 11. These are the texts that people read, whatever the API's own ones say. Only for NO_POOLS, the API
// knows more: whether there is a pool that refuses every sale, or whether the index is still incomplete.
const NO_TOKEN = "There's no token at this address.";
const SLOW = "The network is slow to answer. Try again in a moment.";
const TEXTS: Partial<Record<ApiCode, string>> = {
  NOT_ERC20: NO_TOKEN,
  TOKEN_NOT_FOUND: NO_TOKEN,
  BAD_DECIMALS: "This token reports an unusual number of decimals, so we can't read it.",
  BAD_SUPPLY: "This token reports an unusual supply, so we can't read it.",
  NO_POOLS: "We found no Uniswap v3 or v4 pool that buys this token, so there's nothing to measure.",
  NOTHING_SELLABLE: "Every token is burned, locked or already in the pools.",
  TOO_MANY_TICKS: "This token's pools are too large to read in one go.",
  TOO_MANY_CALLS: "This token has too many pools or locks to read in one go.",
  ENGINES_DISAGREE: "Our two engines didn't agree, so we didn't publish a report. We've been notified.",
  SOURCES_DISAGREE: "Our two data sources didn't match. Try again in a moment.",
  REPORT_TIMEOUT: SLOW,
  UPSTREAM_UNAVAILABLE: SLOW,
  REPORTS_BUSY: "Kireal has reached today's report limit. Earlier reports still work.",
  REPORT_NOT_FOUND: "This report doesn't exist.",
  LOCK_NOT_FOUND: "This lock doesn't exist.",
  JOB_NOT_FOUND: "This request has expired. Ask for the report again.",
};
/** Facts about a token. Asking again gives the same answer. */
const FINAL = new Set<ApiCode>([
  "NOT_ERC20",
  "TOKEN_NOT_FOUND",
  "BAD_DECIMALS",
  "BAD_SUPPLY",
  "NO_POOLS",
  "NOTHING_SELLABLE",
  "REPORT_NOT_FOUND",
  "LOCK_NOT_FOUND",
  "NOT_FOUND",
]);

export function errorText(error: unknown): string {
  if (!(error instanceof ApiError)) return "Something went wrong.";
  if (error.code === "RATE_LIMITED") return `Too many requests. Try again in ${error.retryAfter ?? 60} seconds.`;
  if (error.code === "NO_POOLS" && error.said) return error.said;
  return TEXTS[error.code] ?? `Something went wrong.${error.requestId ? ` Reference: ${error.requestId}` : ""}`;
}
export const canRetry = (error: unknown) => !(error instanceof ApiError && FINAL.has(error.code));
