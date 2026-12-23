/** Display helpers. They only ever round down, so nothing is shown as more than it is. */

const pow10 = (n: number): bigint => 10n ** BigInt(n);
const group = (digits: string): string => digits.replace(/\B(?=(\d{3})+(?!\d))/g, ",");

/** The exact decimal value, without trailing zeros. */
export function formatUnits(value: bigint, decimals: number): string {
  const sign = value < 0n ? "-" : "";
  const digits = (value < 0n ? -value : value).toString().padStart(decimals + 1, "0");
  const whole = digits.slice(0, digits.length - decimals);
  const fraction = digits.slice(digits.length - decimals).replace(/0+$/, "");
  return `${sign}${whole}${fraction ? `.${fraction}` : ""}`;
}
/** The exact decimal value with thousands separators. */
export function formatExact(value: bigint, decimals: number): string {
  const [whole = "0", fraction] = formatUnits(value, decimals).split(".");
  return `${group(whole)}${fraction ? `.${fraction}` : ""}`;
}

const SCALES: readonly (readonly [number, string])[] = [
  [12, "T"],
  [9, "B"],
  [6, "M"],
];

/**
 * A short form with at most `digits` significant digits. From a million on it uses M, B and T, and powers of ten from
 * a quadrillion on. Anything above zero but below one millionth becomes "<0.000001".
 */
export function formatAmount(value: bigint, decimals: number, digits = 6): string {
  if (value === 0n) return "0";
  if (value < 0n) return `-${formatAmount(-value, decimals, digits)}`;
  if (value * 1_000_000n < pow10(decimals)) return "<0.000001";
  const whole = value / pow10(decimals);
  const length = whole === 0n ? 0 : whole.toString().length;
  if (length > 15) return `${significant(value, decimals + length - 1, digits)}e${length - 1}`;
  for (const [power, suffix] of SCALES)
    if (length > power) return `${significant(value, decimals + power, digits)}${suffix}`;
  return significant(value, decimals, digits);
}
function significant(value: bigint, decimals: number, digits: number): string {
  const [whole = "0", fraction = ""] = formatUnits(value, decimals).split(".");
  let keep: number;
  if (whole !== "0") keep = Math.max(0, digits - whole.length);
  else keep = Math.min(fraction.length, (/[1-9]/.exec(fraction)?.index ?? 0) + digits);
  const cut = fraction.slice(0, keep).replace(/0+$/, "");
  return `${group(whole)}${cut ? `.${cut}` : ""}`;
}

/** `part` as a share of `whole`: one decimal from 10%, two below it, and never "0%" for something above zero. */
export function formatRatio(part: bigint, whole: bigint): string | null {
  if (whole <= 0n || part < 0n) return null;
  if (part === 0n) return "0%";
  if (part === whole) return "100%";
  const hundredths = (part * 10_000n) / whole;
  if (hundredths === 0n) return "<0.01%";
  if (hundredths >= 1000n) {
    const tenths = hundredths / 10n;
    return `${group((tenths / 10n).toString())}.${tenths % 10n}%`;
  }
  return `${hundredths / 100n}.${(hundredths % 100n).toString().padStart(2, "0")}%`;
}

/** Quote units per whole token as a decimal string, cut after `places` digits. For display only. */
export function spotPriceDecimal(
  pool: { readonly sqrtPrice: bigint; readonly zeroForOne: boolean },
  tokenDecimals: number,
  quoteDecimals: number,
  places = 18,
): string {
  const square = pool.sqrtPrice * pool.sqrtPrice;
  const [above, below] = pool.zeroForOne ? [square, 1n << 192n] : [1n << 192n, square];
  const scaled = (above * pow10(tokenDecimals + places)) / (below * pow10(quoteDecimals));
  const digits = scaled.toString().padStart(places + 1, "0");
  return `${digits.slice(0, digits.length - places)}.${digits.slice(digits.length - places)}`;
}
