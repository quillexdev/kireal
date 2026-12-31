import { formatAmount, formatExact, formatRatio } from "@kireal/engine/format";

export { formatAmount, formatExact, formatRatio };

/** An asset or a token, as far as showing amounts of it goes. */
export interface Unit {
  /** Null if the token doesn't say, or says nothing that can be shown. */
  readonly symbol: string | null;
  readonly decimals: number;
}
export const symbolOf = ({ symbol }: { readonly symbol: string | null }) => symbol ?? "tokens";

/** The short form with its unit, such as "4.12 ETH". */
export const amountText = (value: bigint, unit: Unit) => `${formatAmount(value, unit.decimals)} ${symbolOf(unit)}`;

/** `part` divided by `whole`, for drawing only. It's more than 1 if the part is the larger one. */
export const ratioOf = (part: bigint, whole: bigint) =>
  whole <= 0n ? 0 : Math.max(0, Number((part * 1_000_000n) / whole) / 1_000_000);
/** The same for a picture that ends where the whole does. */
export const share = (part: bigint, whole: bigint) => Math.min(1, ratioOf(part, whole));

/** Basis points as a percentage without trailing zeros: 10 is "0.1%". */
export const bpsText = (bps: number) => `${bps / 100}%`;
/** Hundredths of a basis point, in which Uniswap counts fees: 3000 is "0.3%". */
export const feeText = (pips: number) => `${pips / 10_000}%`;

export const shortHex = (hex: string) => (hex.length > 13 ? `${hex.slice(0, 6)}…${hex.slice(-4)}` : hex);

/**
 * A price that comes as an exact decimal string with 18 places. Tokens often cost a tiny part of an ETH, so small prices
 * are written out with four significant digits.
 */
export function priceText(decimal: string): string {
  const [whole = "0", fraction = ""] = decimal.split(".");
  const places = fraction.padEnd(18, "0").slice(0, 18);
  const value = BigInt(whole + places);
  if (value >= 10n ** 12n) return formatAmount(value, 18);
  if (value === 0n) return `<0.${"0".repeat(17)}1`;
  const zeros = places.length - String(value).length;
  return `0.${places.slice(0, zeros + 4).replace(/0+$/, "")}`;
}

const part = (options: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", ...options });
const DAY = part({ day: "numeric", month: "short", year: "numeric" });
const TIME = part({ hour: "2-digit", minute: "2-digit" });
const MONTH = part({ month: "short", year: "numeric" });
const at = (seconds: number) => new Date(seconds * 1_000);

// Everybody sees the same clock, so that a shared link says the same everywhere.
export const dayText = (seconds: number) => DAY.format(at(seconds));
export const monthText = (seconds: number) => MONTH.format(at(seconds));
export const momentText = (seconds: number) => `${DAY.format(at(seconds))}, ${TIME.format(at(seconds))} UTC`;

const STEPS = [
  [86_400, "day"],
  [3_600, "hour"],
  [60, "minute"],
] as const;
/** "3 hours", or "less than a minute". */
export function spanText(seconds: number): string {
  for (const [size, name] of STEPS) {
    const n = Math.floor(seconds / size);
    if (n > 0) return `${n} ${name}${n === 1 ? "" : "s"}`;
  }
  return "less than a minute";
}
export const agoText = (seconds: number, now: number) => `${spanText(Math.max(0, now - seconds))} ago`;

export function bytesText(bytes: number): string {
  if (bytes < 1_000) return `${bytes} bytes`;
  return bytes < 1_000_000 ? `${(bytes / 1_000).toFixed(1)} KB` : `${(bytes / 1_000_000).toFixed(1)} MB`;
}
export const countText = (n: number) => n.toLocaleString("en-US");
/** "1 lock", "12 locks". */
export const plural = (n: number, one: string, many = `${one}s`) => `${countText(n)} ${n === 1 ? one : many}`;
