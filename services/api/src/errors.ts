import type { ApiCode } from "@kireal/engine";

/** The status and the text of every error (docs/07 section 5 and docs/08 section 11). The website shows these texts. */
const ERRORS = {
  BAD_REQUEST: [400, "That request isn't valid."],
  NOT_FOUND: [404, "There's nothing at this address."],
  TOKEN_NOT_FOUND: [404, "There's no token at this address."],
  NOT_ERC20: [422, "There's no token at this address."],
  BAD_DECIMALS: [422, "This token reports an unusual number of decimals, so we can't read it."],
  BAD_SUPPLY: [422, "This token reports an unusual supply, so we can't read it."],
  NO_POOLS: [422, "We found no Uniswap v3 or v4 pool that buys this token for {quote}, so there's nothing to measure."],
  NOTHING_SELLABLE: [422, "Every token is burned, locked or already in the pools."],
  TOO_MANY_TICKS: [422, "This token's pools are too large to read in one go."],
  TOO_MANY_CALLS: [422, "This token has too many pools or locks to read in one go."],
  ENGINES_DISAGREE: [500, "Our two engines didn't agree, so we didn't publish a report. We've been notified."],
  SOURCES_DISAGREE: [503, "Our two data sources didn't match. Try again in a moment."],
  REPORT_TIMEOUT: [504, "The network is slow to answer. Try again in a moment."],
  REPORTS_BUSY: [503, "Kireal has reached today's report limit. Earlier reports still work."],
  REPORT_NOT_FOUND: [404, "This report doesn't exist."],
  LOCK_NOT_FOUND: [404, "This lock doesn't exist."],
  JOB_NOT_FOUND: [404, "This request has expired. Ask for the report again."],
  RATE_LIMITED: [429, "Too many requests. Try again in {seconds} seconds."],
  UPSTREAM_UNAVAILABLE: [503, "The network is slow to answer. Try again in a moment."],
  INTERNAL: [500, "Something went wrong. Reference: {requestId}"],
} as const satisfies Record<ApiCode, readonly [number, string]>;

type Values = Readonly<Record<string, string | number | boolean | null>>;
export type ErrorStatus = (typeof ERRORS)[ApiCode][0];
export interface ErrorBody {
  readonly error: { readonly code: ApiCode; readonly message: string; readonly requestId: string };
}

/** Two more reasons for a report without a pool. Neither of them means that there is none. */
function noPools({ indexPercent, refused }: Values, usual: string): string {
  if (typeof indexPercent === "number") {
    return "We found no Uniswap v3 or v4 pool that buys this token for {quote} yet. Still indexing Uniswap v4 pools ({indexPercent}%). Some pools may be missing.";
  }
  if (typeof refused !== "number" || refused === 0) return usual;
  if (refused === 1)
    return "The one pool that buys this token for {quote} has a hook that refused every sale we tried.";
  return "The {refused} pools that buy this token for {quote} have hooks that refused every sale we tried.";
}

export function describeApiError(
  code: ApiCode,
  requestId: string,
  values: Values = {},
): { status: ErrorStatus; body: ErrorBody } {
  const [status, usual] = ERRORS[code];
  const text = code === "NO_POOLS" ? noPools(values, usual) : usual;
  const message = text.replaceAll(/\{(\w+)\}/g, (_, name) => String(name === "requestId" ? requestId : values[name]));
  return { status, body: { error: { code, message, requestId } } };
}
