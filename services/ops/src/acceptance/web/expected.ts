import type { Report, Token } from "@kireal/api/schemas";
import { vested } from "@kireal/engine";
import { formatAmount, formatExact, formatRatio } from "@kireal/engine/format";

// What pages have to say, letter by letter (docs/08). It's written here once more from the API's numbers, because a
// text that comes from the site's own code would always match.

export interface Unit {
  readonly symbol: string | null;
  readonly decimals: number;
}
export const amountText = (value: bigint | string, { symbol, decimals }: Unit) =>
  `${formatAmount(BigInt(value), decimals)} ${symbol ?? "tokens"}`;
/** The same down to the smallest unit. Every amount on the site has it as its tooltip. */
export const exactText = (value: bigint | string, { symbol, decimals }: Unit) =>
  `${formatExact(BigInt(value), decimals)} ${symbol ?? "tokens"}`;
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

const DAY_SECONDS = 86_400;
const WEEK_SECONDS = 7 * DAY_SECONDS;
/** "23 Dec to 29 Dec 2026", and with both years if they aren't the same. */
function weekText(from: number): string {
  const [first = "", last = ""] = [from, from + WEEK_SECONDS - DAY_SECONDS].map(dayText);
  return `${first.slice(-4) === last.slice(-4) ? first.slice(0, -5) : first} to ${last}`;
}
/** What unlocks when: every day if there are at most 14 of them, or else every week from the first day on. */
export function unlockRows(unlocks: Token["unlocks"]): readonly { readonly name: string; readonly amount: bigint }[] {
  const [first] = unlocks;
  if (!first) return [];
  const between = (from: number, to: number) =>
    unlocks.reduce((sum, { day, amount }) => (day >= from && day < to ? sum + BigInt(amount) : sum), 0n);
  const weeks = unlocks.map(({ day }) => first.day + Math.floor((day - first.day) / WEEK_SECONDS) * WEEK_SECONDS);
  const rows =
    unlocks.length <= 14
      ? unlocks.map(({ day, amount }) => ({ name: dayText(day), amount: BigInt(amount) }))
      : [...new Set(weeks)].map((from) => ({ name: weekText(from), amount: between(from, from + WEEK_SECONDS) }));
  return rows.length > 1 ? [...rows, { name: "All together", amount: between(0, Number.POSITIVE_INFINITY) }] : rows;
}

/** What the contract knows about a lock and the page of a lock needs. Times are Unix seconds. */
export interface LockTerms {
  readonly total: bigint;
  readonly released: bigint;
  readonly start: bigint;
  readonly cliff: bigint;
  readonly duration: bigint;
}
/** What has vested at a time. The page may be a few seconds behind a block that has released more than that. */
export function vestedOf({ total, released, start, cliff, duration }: LockTerms, time: bigint): bigint {
  const due = vested(total, start, cliff, duration, time);
  return due > released ? due : released;
}
/** The first thing that somebody reads about a lock. */
export function lockAnswer(lock: LockTerms, time: bigint, unit: Unit): string {
  const { total, released, cliff, start, duration } = lock;
  const all = amountText(total, unit);
  const bare = (value: bigint) => formatAmount(value, unit.decimals);
  const [from, end] = [momentText(Number(cliff)), momentText(Number(start + duration))];
  if (time >= start + duration) {
    if (released === total) return `All ${all} have vested. Everything was released to the beneficiary.`;
    return `All ${all} have vested. ${released === 0n ? "Nothing was released yet." : `${bare(released)} of them were released so far.`}`;
  }
  const now = vestedOf(lock, time);
  if (now > 0n) {
    return `${bare(now)} of ${all} have vested. That's ${ratioText(now, total)}. The rest vests bit by bit until ${end}.`;
  }
  const first = vested(total, start, cliff, duration, cliff);
  const later =
    first === total
      ? `They vest all at once on ${end}.`
      : first === 0n
        ? `They vest bit by bit from ${from} until ${end}.`
        : `${amountText(first, unit)} vest on ${from}, and the rest bit by bit until ${end}.`;
  return `None of the ${all} have vested yet. ${later}`;
}

const pays = ({ best }: Report["sizes"][number]) => best.source !== "none";

/** The first thing that somebody reads about a report. */
export function answerText(report: Report): string {
  const { sizes, token, quote } = report;
  const asset = assetOf(quote.asset);
  const whole = sizes.at(-1);
  const largest = sizes.findLast(pays);
  if (!whole || !largest) return "No pool would quote a sale of this token.";
  if (largest !== whole) {
    const { bps, best } = largest;
    const paid = amountText(best.out, asset);
    return `The largest sale the pool would quote is ${percent(bps)} of what can be sold, for ${paid}.`;
  }
  const { amount, faceValue, best, engine } = whole;
  const ratio = ratioText(best.out, faceValue);
  return [
    `If all ${amountText(amount, token)} that can be sold went to the pools now, sellers would get ${amountText(best.out, asset)}.`,
    ...(ratio === null ? [] : [`That's ${ratio} of its ${amountText(faceValue, asset)} face value.`]),
    ...(best.source === "engine" && BigInt(engine.sold) < BigInt(amount) ? [dryText(report, engine.sold)] : []),
  ].join(" ");
}
/** What a page says about a sale of which the pools only take a part. */
export function dryText({ token, hookedPools, skippedPools, skippedCount }: Report, sold: bigint | string): string {
  const dry = `run dry after ${amountText(sold, token)}.`;
  // Nobody knows what such pools would take, and the API only names the first of those that were left out.
  const isUnknown = ({ reason }: Report["skippedPools"][number]) => ["BEYOND_LIMIT", "TOO_MANY_TICKS"].includes(reason);
  return hookedPools.length > 0 || skippedCount > skippedPools.length || skippedPools.some(isUnknown)
    ? `The pools that Kireal can compute ${dry} Others might take some of the rest.`
    : `The pools ${dry} The rest couldn't be sold at any price.`;
}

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
