import { BPS, curveBuy, curveSell, mulDivUp } from "@kireal/engine";
import { formatExact, formatUnits } from "@kireal/engine/format";
import { formatAmount, formatRatio, priceText, type Unit } from "./format";
import { parseAmount } from "./parse";

/** The tokens of a curve have no name here. Like most tokens, they have as many decimals as ETH. */
export const TOKENS: Unit = { symbol: null, decimals: 18 };
const ONE = 10n ** 18n;

// A link can say anything, so there is a limit for everything. With these numbers, nothing outgrows 256 bits.
const MOST_ETH = 10n ** 12n * ONE;
const MOST_TOKENS = 10n ** 18n * ONE;
export const MAX_TRADES = 50;
/** Characters in one field. */
export const MAX_TEXT = 48;

export type CurveField = "eth" | "tokens" | "sale" | "fee";
export interface TypedTrade {
  readonly kind: "buy" | "sell";
  /** ETH for a buy, and tokens for a sale. */
  readonly amount: string;
}
/** Everything that somebody typed, as it stands in the URL. */
export interface TypedCurve extends Readonly<Record<CurveField, string>> {
  readonly trades: readonly TypedTrade[];
}

export function readTyped(values: URLSearchParams | null): TypedCurve {
  const text = (name: CurveField) => (values?.get(name) ?? "").slice(0, MAX_TEXT);
  const lines = (values?.get("trades") ?? "").split("\n").slice(0, MAX_TRADES);
  const trades = lines.flatMap((line): TypedTrade[] => {
    const [, kind, amount = ""] = /^(buy|sell) (.*)$/.exec(line) ?? [];
    return kind === "buy" || kind === "sell" ? [{ kind, amount: amount.slice(0, MAX_TEXT) }] : [];
  });
  return { eth: text("eth"), tokens: text("tokens"), sale: text("sale"), fee: text("fee"), trades };
}
export const writeTyped = ({ trades, ...numbers }: TypedCurve): Record<string, string> => ({
  ...numbers,
  trades: trades.map(({ kind, amount }) => `${kind} ${amount}`).join("\n"),
});

/** What a curve counts with at one moment. A token costs `x / y`. */
export interface Reserves {
  /** ETH */
  readonly x: bigint;
  /** Tokens */
  readonly y: bigint;
}
export interface LaunchCurve {
  readonly start: Reserves;
  /** When every token that was for sale is sold. */
  readonly end: Reserves;
  readonly k: bigint;
  readonly feeBps: bigint;
}

/** The curve when `y` tokens are left (docs/04 section 7). */
const reservesAt = (k: bigint, y: bigint): Reserves => ({ x: mulDivUp(k, 1n, y), y });
export const afterSelling = ({ start, k }: LaunchCurve, tokens: bigint) => reservesAt(k, start.y - tokens);

/** A number above zero, or what is wrong with it. */
function readNumber(text: string, most: bigint): bigint | string {
  const amount = parseAmount(text, 18);
  if (amount === null) return "Enter a number with at most 18 decimals, such as 1500 or 0.25.";
  if (amount === 0n) return "Enter a number above zero.";
  return amount > most ? `Enter at most ${formatExact(most, 18)}.` : amount;
}

/** Whether it can still become a number, such as "0." or "1,0" on the way to 0.25 and 1,000. That's no mistake yet. */
export const isUnfinished = (text: string) => !parseAmount(text, 18) && /^[\d\s,_]*\.?\d{0,18}$/.test(text);

interface CurveInput {
  /** Both reserves can be read, so there is a first price. */
  readonly start: Reserves | null;
  /** Everything can be read. */
  readonly curve: LaunchCurve | null;
  readonly problems: Readonly<Partial<Record<CurveField, string>>>;
}
/** The curve that somebody described. An empty field isn't a problem, and an empty fee is no fee. */
export function readCurve(typed: TypedCurve): CurveInput {
  const problems: Partial<Record<CurveField, string>> = {};
  const read = (field: CurveField, parse: (text: string) => bigint | string): bigint | null => {
    if (typed[field].trim() === "") return null;
    const value = parse(typed[field]);
    if (typeof value === "bigint") return value;
    problems[field] = value;
    return null;
  };
  const x = read("eth", (text) => readNumber(text, MOST_ETH));
  const y = read("tokens", (text) => readNumber(text, MOST_TOKENS));
  const sale = read("sale", (text) => {
    const amount = readNumber(text, MOST_TOKENS);
    if (y === null || typeof amount === "string" || amount < y) return amount;
    return `This has to be less than the ${formatExact(y, 18)} virtual tokens.`;
  });
  const fee = read("fee", (text) => {
    const bps = parseAmount(text, 2);
    if (bps === null) return "Enter a percentage with at most two decimals, such as 0.25.";
    return bps < BPS ? bps : "The fee has to be below 100%.";
  });
  const start = x === null || y === null ? null : { x, y };
  if (!start || sale === null || problems.fee) return { start, curve: null, problems };
  const k = start.x * start.y;
  return { start, curve: { start, end: reservesAt(k, start.y - sale), k, feeBps: fee ?? 0n }, problems };
}

export interface Trade {
  /** ETH for a buy, and tokens for a sale. */
  readonly used: bigint;
  /** What a buy didn't need, because it took the last tokens. */
  readonly spare: bigint;
  readonly out: bigint;
  /** Always ETH. */
  readonly fee: bigint;
  readonly after: Reserves;
}

/** What buyers have to pay in all for `net` to reach the curve. */
const withFee = (net: bigint, feeBps: bigint) => mulDivUp(net, BPS, BPS - feeBps);

function buy({ end, k, feeBps }: LaunchCurve, now: Reserves, eth: bigint): Trade {
  const { x, y, fee, out } = curveBuy({ ...now, k, feeBps }, eth);
  if (y >= end.y) return { used: eth, spare: 0n, out, fee, after: { x, y } };
  // There aren't that many tokens left. The curve takes what the rest costs, and no more.
  const net = end.x - now.x;
  const used = withFee(net, feeBps);
  return { used, spare: eth - used, out: now.y - end.y, fee: used - net, after: end };
}
function sell({ start, k, feeBps }: LaunchCurve, now: Reserves, tokens: bigint): Trade {
  const { x, y, fee, out } = curveSell({ ...now, k, feeBps, x0: start.x }, tokens);
  return { used: tokens, spare: 0n, out, fee, after: { x, y } };
}

/** What comes of one typed trade, or why it can't happen. Null if nothing is typed yet. */
function tradeOf(curve: LaunchCurve, now: Reserves, { kind, amount }: TypedTrade): Trade | string | null {
  if (amount.trim() === "") return null;
  const wanted = readNumber(amount, kind === "buy" ? MOST_ETH : MOST_TOKENS);
  if (typeof wanted === "string") return wanted;
  if (kind === "buy") {
    if (now.y === curve.end.y) return "Every token is sold by then, so nobody can buy until someone sells.";
    return buy(curve, now, wanted);
  }
  const bought = curve.start.y - now.y;
  if (bought === 0n) return "Nobody has bought any tokens by then, so there's nothing to sell.";
  if (wanted > bought) return `Only ${formatExact(bought, 18)} tokens have been bought by then.`;
  return sell(curve, now, wanted);
}

export interface Run {
  /** One for each typed trade, as `tradeOf` gives it. */
  readonly trades: readonly (Trade | string | null)[];
  readonly now: Reserves;
  /** What buyers paid, with fees. */
  readonly paid: bigint;
  /** What sellers get in all if every token comes back. */
  readonly back: bigint;
}
/** Runs trades one after another. One that can't happen changes nothing for the next one. */
export function runTrades(curve: LaunchCurve, typed: readonly TypedTrade[]): Run {
  let now = curve.start;
  let [paid, got] = [0n, 0n];
  const trades: (Trade | string | null)[] = [];
  for (const one of typed) {
    const trade = tradeOf(curve, now, one);
    trades.push(trade);
    if (trade === null || typeof trade === "string") continue;
    now = trade.after;
    if (one.kind === "buy") paid += trade.used;
    else got += trade.out;
  }
  return { trades, now, paid, back: got + sell(curve, now, curve.start.y - now.y).out };
}

/** What buyers pay in all until everything is sold. Every buy rounds its own fee up, so it's only nearly exact. */
export const costOfAll = ({ start, end, feeBps }: LaunchCurve) => withFee(end.x - start.x, feeBps);

/** What one token costs without the fee, in the smallest unit of ETH. */
export const priceOf = ({ x, y }: Reserves) => (x * ONE) / y;
/** The space doesn't break, because such a long number is hard to read without its unit. */
export const priceLabel = (price: bigint) => `${priceText(formatUnits(price, 18))}\u00a0ETH`;

/** How far the last price is above the first one: "15.5 times as high", or "12.3% higher". */
export function riseText({ start, end }: LaunchCurve): string {
  const [first, last] = [start.x * end.y, end.x * start.y];
  if (last >= 2n * first) return `${formatAmount((last * ONE) / first, 18, 3)}\u00a0times as high`;
  return `${formatRatio(last - first, first)} higher`;
}
