/** Engine errors with the process exit code from docs/04 section 9.3. */
export const ENGINE_EXIT = {
  BAD_ENCODING: 2,
  BAD_HEADER: 2,
  BAD_VERSION: 2,
  BAD_LINE: 2,
  BAD_NUMBER: 2,
  BAD_ADDRESS: 2,
  BAD_ORDER: 2,
  BAD_END: 2,
  BAD_PRICE: 2,
  BAD_TICK: 2,
  BAD_POOLS: 2,
  BAD_LIQUIDITY: 3,
  OVERFLOW: 3,
  DIV_ZERO: 3,
  SUPPLY_MISMATCH: 3,
  BAD_CURVE: 3,
  EXCEEDS_CIRCULATING: 3,
  NOTHING_SELLABLE: 4,
} as const;
export type EngineCode = keyof typeof ENGINE_EXIT;

/** Errors that the API returns. The text for each one is in docs/08 section 11. */
export const API_CODES = [
  "BAD_REQUEST",
  "NOT_FOUND",
  "TOKEN_NOT_FOUND",
  "NOT_ERC20",
  "BAD_DECIMALS",
  "BAD_SUPPLY",
  "NO_POOLS",
  "NOTHING_SELLABLE",
  "TOO_MANY_TICKS",
  "TOO_MANY_CALLS",
  "ENGINES_DISAGREE",
  "SOURCES_DISAGREE",
  "REPORT_TIMEOUT",
  "REPORTS_BUSY",
  "REPORT_NOT_FOUND",
  "LOCK_NOT_FOUND",
  "JOB_NOT_FOUND",
  "RATE_LIMITED",
  "UPSTREAM_UNAVAILABLE",
  "INTERNAL",
] as const;
export type ApiCode = (typeof API_CODES)[number];

export type ErrorCode = EngineCode | ApiCode;

/** The one error class for problems that Kireal itself defines. */
export class KirealError extends Error {
  readonly code: ErrorCode;
  readonly detail: Readonly<Record<string, string | number | boolean | null>>;

  constructor(
    code: ErrorCode,
    detail: Record<string, string | number | boolean | null> = {},
    options?: { cause?: unknown },
  ) {
    super(code, options);
    this.name = "KirealError";
    this.code = code;
    this.detail = detail;
  }
}

export function isEngineCode(code: string): code is EngineCode {
  return Object.hasOwn(ENGINE_EXIT, code);
}
export function isApiCode(code: string): code is ApiCode {
  return (API_CODES as readonly string[]).includes(code);
}
