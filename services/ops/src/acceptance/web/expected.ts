import type { Report } from "@kireal/api/schemas";
import { formatAmount, formatRatio } from "@kireal/engine/format";

// What pages have to say, letter by letter (docs/08). It's written here once more from the API's numbers, because a
// text that comes from the site's own code would always match.

interface Unit {
  readonly symbol: string | null;
  readonly decimals: number;
}
export const amountText = (value: bigint | string, { symbol, decimals }: Unit) =>
  `${formatAmount(BigInt(value), decimals)} ${symbol ?? "tokens"}`;
export const assetOf = (asset: "ETH" | "USDG"): Unit => ({ symbol: asset, decimals: asset === "ETH" ? 18 : 6 });
export const ratioText = (part: bigint | string, whole: bigint | string) => formatRatio(BigInt(part), BigInt(whole));
export const percent = (bps: number) => `${bps / 100}%`;
export const count = (value: string | number) => BigInt(value).toLocaleString("en-US");
export const shortHex = (hex: string) => `${hex.slice(0, 6)}…${hex.slice(-4)}`;

const inUtc = (options: Intl.DateTimeFormatOptions) =>
  new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", ...options });
const DAY = inUtc({ day: "numeric", month: "short", year: "numeric" });
const TIME = inUtc({ hour: "2-digit", minute: "2-digit" });
export const dayText = (seconds: number) => DAY.format(seconds * 1_000);
export const momentText = (seconds: number) => `${dayText(seconds)}, ${TIME.format(seconds * 1_000)} UTC`;

const pays = ({ best }: Report["sizes"][number]) => best.source !== "none";

/** The first thing that somebody reads about a report. */
export function answerText({ sizes, token, quote }: Report): string {
  const asset = assetOf(quote.asset);
  const whole = sizes.at(-1);
  const largest = sizes.findLast(pays);
  if (!whole || !largest) return "No pool would quote a sale of this token.";
  if (largest !== whole) {
    const { bps, best } = largest;
    return `The largest sale the pool would quote is ${percent(bps)} of the supply, for ${amountText(best.out, asset)}.`;
  }
  const { amount, faceValue, best, engine } = whole;
  const ratio = ratioText(best.out, faceValue);
  return [
    `If all ${amountText(amount, token)} that can be sold went to the pools now, sellers would get ${amountText(best.out, asset)}.`,
    ...(ratio === null ? [] : [`That's ${ratio} of its ${amountText(faceValue, asset)} face value.`]),
    ...(best.source === "engine" && BigInt(engine.sold) < BigInt(amount) ? [dryText(engine.sold, token)] : []),
  ].join(" ");
}
export const dryText = (sold: bigint | string, token: Unit) =>
  `The pools run dry after ${amountText(sold, token)}. The rest couldn't be sold at any price.`;

export function checkText({ chainCheck, sizes }: Report): string {
  const checks = sizes.flatMap(({ engine: { legs }, check }) => (legs.length > 0 ? legs : check ? [{ check }] : []));
  const answered = checks.filter(({ check }) => check !== "unavailable").length;
  return {
    match: "Matches Uniswap's quoter",
    partial: `Matches where the quoter could answer (${answered} of ${checks.length})`,
    differs: "Differs from Uniswap's quoter. Treat this report with care while we look into it.",
    quoted: "Priced by Uniswap's quoter, and a trial sale was paid the same",
    unavailable: "Couldn't be checked. The node no longer has this block.",
  }[chainCheck];
}
