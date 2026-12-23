import { randomInt } from "node:crypto";
import {
  ask,
  BlockReader,
  ETH,
  hookChangesSwaps,
  LogReader,
  type QuoteAsset,
  quoteAssets,
  stateViewAbi,
  v3FactoryAbi,
  v3PoolAbi,
} from "@kireal/chain";
import { reports, v4Pools } from "@kireal/db";
import { type Address, MAX_SQRT_PRICE, MIN_SQRT_PRICE, Q96 } from "@kireal/engine";
import { sleep } from "@kireal/service-shared/shutdown";
import { inArray, or, sql } from "drizzle-orm";
import type { OpsContext } from "../context.ts";
import type { QuotablePool } from "./quotes.ts";

export type Kind = "v3" | "v4" | "hooked";
/** A token that somebody made a pool for, and that pool. */
export interface LiveToken {
  readonly token: Address;
  readonly quote: QuoteAsset;
  readonly pool: QuotablePool;
  /** Whether nobody has ever asked for a report about it here. */
  readonly isNew: boolean;
}

/** Pools to look at before choosing. Most pools of a chain are empty. */
const LOOKED_AT = 1_500;
/** Where v3 pools are looked for: so many stretches of the chain, of so many blocks each. */
const STRETCHES = 12;
const STRETCH = 200_000n;

/**
 * Tokens with a pool that has liquidity, in random places of the chain. Those without a report come first, so that a
 * second run looks at others than the first one. No token appears twice. Nobody chose them, and nobody should see which
 * ones they are.
 */
export async function liveTokens(context: OpsContext, count: number): Promise<Readonly<Record<Kind, LiveToken[]>>> {
  const [v3, v4] = await Promise.all([v3Candidates(context), v4Candidates(context)]);
  const { db } = context.database;
  const tokens = [...new Set([...v3, ...v4].map(({ token }) => token))];
  const known = await db.selectDistinct({ token: reports.token }).from(reports).where(inArray(reports.token, tokens));
  return choose(v3, v4, new Set(known.map(({ token }) => token)), count);
}

export interface Candidate extends Omit<LiveToken, "isNew"> {
  /** What the pool would hold of the quote asset if its liquidity were the same at every price. In dollars or so. */
  readonly depth: bigint;
}

/** Up to `count` tokens of each kind. `known` ones only fill the places that are left, and they come last. */
export function choose(
  v3: readonly Candidate[],
  v4: readonly Candidate[],
  known: ReadonlySet<Address>,
  count: number,
): Record<Kind, LiveToken[]> {
  const seen = new Set<Address>();
  const pick = (candidates: readonly Candidate[]): LiveToken[] => {
    const own = candidates.filter(({ token }) => !seen.has(token) && seen.add(token));
    const fresh = ofEveryDepth(
      own.filter(({ token }) => !known.has(token)),
      count,
    );
    const others = ofEveryDepth(
      own.filter(({ token }) => known.has(token)),
      count - fresh.length,
    );
    const as =
      (isNew: boolean) =>
      ({ token, quote, pool }: Candidate) => ({ token, quote, pool, isNew });
    return [...fresh.map(as(true)), ...others.map(as(false))];
  };
  const isHooked = ({ pool }: Candidate) => pool.kind === "v4" && hookChangesSwaps(pool.key.hooks);
  return {
    v3: pick(v3),
    v4: pick(v4.filter((candidate) => !isHooked(candidate))),
    hooked: pick(v4.filter(isHooked)),
  };
}

/** At most `count` of them, from the deepest pool to the shallowest, but mixed: some of every depth come first. */
function ofEveryDepth(candidates: readonly Candidate[], count: number): Candidate[] {
  const sorted = candidates.toSorted((a, b) => (a.depth > b.depth ? -1 : 1));
  const size = Math.min(count, sorted.length);
  const picked = Array.from({ length: size }, (_, i) => sorted[Math.floor((i * sorted.length) / size)] as Candidate);
  return [0, 2, 1, 3].flatMap((start) => picked.filter((_, i) => i % 4 === start));
}
/** A dollar in the smallest unit, roughly. It only has to put pools of both assets into one order. */
const DOLLAR: Record<QuoteAsset, bigint> = { ETH: 3n * 10n ** 14n, USDG: 10n ** 6n };

function assetOf({ chain }: OpsContext, address: Address): QuoteAsset | null {
  const { weth, usdg } = chain.uniswap;
  if (address === ETH || address === weth) return "ETH";
  return address === usdg && quoteAssets(chain.uniswap).includes("USDG") ? "USDG" : null;
}
/** Which side of a pool is the token. Null if both are quote assets, or neither is. */
function sidesOf(context: OpsContext, currency0: Address, currency1: Address) {
  const [first, second] = [assetOf(context, currency0), assetOf(context, currency1)];
  if (first && !second) return { token: currency1, quoteToken: currency0, quote: first, zeroForOne: false };
  if (second && !first) return { token: currency0, quoteToken: currency1, quote: second, zeroForOne: true };
  return null;
}
function depthOf(quote: QuoteAsset, zeroForOne: boolean, price: bigint, liquidity: bigint): bigint {
  // Reports leave out pools at the very end of all prices, so those say nothing about a report.
  if (price <= MIN_SQRT_PRICE || price >= MAX_SQRT_PRICE || liquidity === 0n) return 0n;
  return (zeroForOne ? (liquidity * price) / Q96 : (liquidity * Q96) / price) / DOLLAR[quote];
}

async function v4Candidates(context: OpsContext): Promise<Candidate[]> {
  const { chain, client, database } = context;
  const { weth, usdg, stateView } = chain.uniswap;
  const quotes = [ETH, weth, ...(usdg ? [usdg] : [])];
  const rows = await database.db
    .select()
    .from(v4Pools)
    .where(or(inArray(v4Pools.currency0, quotes), inArray(v4Pools.currency1, quotes)))
    .orderBy(sql`random()`)
    .limit(2 * LOOKED_AT);
  // As many with a hook as without one.
  const [hooked, plain] = [true, false].map((changes) =>
    rows.filter(({ hooks }) => hookChangesSwaps(hooks) === changes).slice(0, LOOKED_AT / 2),
  );
  const pools = [...(hooked ?? []), ...(plain ?? [])];
  const reader = new BlockReader(client, await client.getBlockNumber());
  const [slots, liquidity] = await Promise.all([
    reader.all(pools.map(({ id }) => ask(stateView, stateViewAbi, "getSlot0", [id]))),
    reader.all(pools.map(({ id }) => ask(stateView, stateViewAbi, "getLiquidity", [id]))),
  ]);
  return pools.flatMap(({ currency0, currency1, fee, tickSpacing, hooks }, i) => {
    const sides = sidesOf(context, currency0, currency1);
    if (!sides) return [];
    const { token, quote, zeroForOne } = sides;
    const depth = depthOf(quote, zeroForOne, slots[i]?.[0] ?? 0n, liquidity[i] ?? 0n);
    const key = { currency0, currency1, fee, tickSpacing, hooks };
    return depth > 0n ? [{ token, quote, depth, pool: { kind: "v4" as const, key, zeroForOne } }] : [];
  });
}

/** Kireal doesn't index v3 pools, because their factory can be asked for each token. So these come from its events. */
async function v3Candidates(context: OpsContext): Promise<Candidate[]> {
  const { chain, client, env, life } = context;
  const head = await client.getBlockNumber();
  const events = [v3FactoryAbi[3]] as const;
  const logs = new LogReader(env.RPC_URLS_A, { startRange: STRETCH / 4n, maxRange: STRETCH, sleep });
  const found = new Map<Address, { token0: Address; token1: Address; fee: number }>();
  const isShort = head < STRETCH * BigInt(STRETCHES);
  for (let i = 0; i < (isShort ? 1 : STRETCHES); i++) {
    const from = isShort ? 0n : BigInt(randomInt(Number(head - STRETCH)));
    const to = isShort ? head : from + STRETCH;
    for (const { args } of await logs.readAll({ address: chain.uniswap.v3Factory, events }, from, to, life.signal)) {
      const lower = (address: string) => address.toLowerCase() as Address;
      found.set(lower(args.pool), { token0: lower(args.token0), token1: lower(args.token1), fee: args.fee });
    }
  }
  const pools = [...found].filter(([, { token0, token1 }]) => sidesOf(context, token0, token1)).slice(0, LOOKED_AT);
  const reader = new BlockReader(client, head);
  const [slots, liquidity] = await Promise.all([
    reader.all(pools.map(([pool]) => ask(pool, v3PoolAbi, "slot0", []))),
    reader.all(pools.map(([pool]) => ask(pool, v3PoolAbi, "liquidity", []))),
  ]);
  return pools.flatMap(([, { token0, token1, fee }], i) => {
    const sides = sidesOf(context, token0, token1);
    if (!sides) return [];
    const { token, quoteToken, quote, zeroForOne } = sides;
    const depth = depthOf(quote, zeroForOne, slots[i]?.[0] ?? 0n, liquidity[i] ?? 0n);
    return depth > 0n
      ? [{ token, quote, depth, pool: { kind: "v3" as const, tokenIn: token, tokenOut: quoteToken, fee } }]
      : [];
  });
}
