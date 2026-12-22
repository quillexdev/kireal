import {
  type Address,
  BPS,
  type Hex,
  type HookedPool,
  KirealError,
  MAX_POOLS,
  MAX_SQRT_PRICE,
  MAX_U128,
  MIN_SQRT_PRICE,
  mulDiv,
  PIPS,
  type PoolState,
  SIZES,
  sell,
  writeSnapshot,
} from "@kireal/engine";
import type { PublicClient } from "viem";
import { v2FactoryAbi, v2PairAbi } from "./abis.ts";
import {
  type ChainConfig,
  ETH,
  QUOTE_DECIMALS,
  type QuoteAsset,
  quoteTokens,
  type UniswapContracts,
} from "./config.ts";
import { type KnownLocks, readExcluded } from "./excluded.ts";
import { hookChangesSwaps } from "./hooks.ts";
import { ask, BlockReader, type RequestBudget } from "./multicall.ts";
import { findV3Pools, openV3Pools } from "./pools-v3.ts";
import { openV4Pools, type V4Pool } from "./pools-v4.ts";
import { askV4Quoter } from "./quoter.ts";
import { type OpenPool, readTicks } from "./ticks.ts";
import { readToken } from "./token.ts";

/** Of a token's pools, at most this many are read in full. If there are more, a first look at all of them decides. */
const MAX_CANDIDATES = 100;
/** How much of the tick bitmaps a first look reads, over all pools. */
const FIRST_LOOK_WORDS = 40_000;
/** Roughly what one quote takes. It's more in pools with many ticks or a busy hook. */
const QUOTE_GAS = 300_000;
/** How many of the pools that were left out are listed one by one. */
const MAX_LISTED = 100;

/** Why a pool isn't part of a report. */
export type SkipReason =
  /** It has more ticks than a snapshot may hold. */
  | "TOO_MANY_TICKS"
  /** The report already has as many pools as it may, and they pay more. */
  | "BEYOND_LIMIT"
  /** Nobody offers to buy there, at this price or at a lower one. */
  | "NO_LIQUIDITY"
  /** Its fee is the whole amount, so it never pays anything. */
  | "FULL_FEE"
  /** Its price is the lowest or the highest one that Uniswap allows. */
  | "EDGE_PRICE";
export interface SkippedPool {
  readonly id: Hex;
  readonly reason: SkipReason;
}
export interface V2Pair {
  readonly pair: Address;
  /** How much ETH or USDG it holds. */
  readonly reserve: bigint;
}

export interface SnapshotRequest {
  readonly token: Address;
  readonly quote: QuoteAsset;
  readonly block: bigint;
  readonly config: ChainConfig;
  /** The v4 pools that have the token on one side and the asset on the other, from an index or from findV4Pools. */
  readonly v4Pools: readonly V4Pool[];
  /** Null where KirealLocks doesn't exist. */
  readonly locks: KnownLocks | null;
  readonly budget?: RequestBudget;
}
/** What a page needs next to the snapshot. It isn't part of the report's hash. */
export interface SnapshotMeta {
  readonly symbol: string | null;
  readonly name: string | null;
  /** The v4 pools in the snapshot. Without these values nobody could ask the quoter about them. */
  readonly v4Pools: readonly V4Pool[];
  readonly skipped: readonly SkippedPool[];
  readonly skippedCounts: Readonly<Partial<Record<SkipReason, number>>>;
  /** Reports don't cover Uniswap v2, so they say when a token is also traded there. */
  readonly v2: V2Pair | null;
  /** When the last token in Kireal's locks vests, in Unix seconds. */
  readonly lockedUntil: number | null;
}

type Skip = (id: Hex, reason: SkipReason) => void;
type OpenV4Pool = OpenPool & { readonly key: V4Pool };

/** Reads everything that a report about selling `token` for `quote` needs, at one block (docs/04 section 2). */
export async function buildSnapshot(
  c: PublicClient,
  r: SnapshotRequest,
): Promise<{ bytes: Uint8Array; meta: SnapshotMeta }> {
  const { token, quote } = r;
  const { chainId, uniswap } = r.config;
  const others = quoteTokens(uniswap, quote);
  // WETH can't be sold for ETH, nor USDG for USDG.
  if (others.length === 0 || others.includes(token)) throw new KirealError("NO_POOLS", { quote });

  const reader = new BlockReader(c, r.block, r.budget);
  const [{ timestamp }, info, v3Pools, v4Pools, v2] = await Promise.all([
    reader.header(),
    readToken(reader, token),
    findV3Pools(reader, uniswap, token),
    openV4Pools(reader, uniswap.poolManager, token, r.v4Pools),
    findV2Pair(reader, uniswap, token, others),
  ]);
  const [{ rows: excluded, lockedUntil }, openV3] = await Promise.all([
    readExcluded(reader, {
      token,
      timestamp,
      // The other asset's pools hold tokens too.
      pools: [...v3Pools.map(({ address }) => address), uniswap.poolManager],
      locks: r.locks,
    }),
    openV3Pools(
      reader,
      token,
      v3Pools.filter((pool) => pool.quote === quote),
    ),
  ]);

  const skipped: SkippedPool[] = [];
  const skip: Skip = (id, reason) => void skipped.push({ id, reason });
  // A pool without a price doesn't exist yet at this block, or nobody has opened it.
  const priced = <P extends OpenPool>(pools: readonly P[]): P[] =>
    pools.filter(({ id, sqrtPrice }) => {
      if (sqrtPrice === 0n) return false;
      const inside = sqrtPrice > MIN_SQRT_PRICE && sqrtPrice < MAX_SQRT_PRICE;
      if (!inside) skip(id, "EDGE_PRICE");
      return inside;
    });
  const openV4 = priced(v4Pools);
  const hooked = openV4.filter(({ key }) => hookChangesSwaps(key.hooks));
  const exact = [...priced(openV3), ...openV4.filter(({ key }) => !hookChangesSwaps(key.hooks))].filter((pool) => {
    if (pool.fee >= PIPS) skip(pool.id, "FULL_FEE");
    return pool.fee < PIPS;
  });
  const noPools = () => {
    const tooLarge = skipped.some(({ reason }) => reason === "TOO_MANY_TICKS");
    return new KirealError(tooLarge ? "TOO_MANY_TICKS" : "NO_POOLS", { quote, v2Pair: v2?.pair ?? null });
  };
  if (exact.length + hooked.length === 0) throw noPools();

  const held = excluded.reduce((sum, { amount }) => sum + amount, 0n);
  if (held > info.supply) throw new KirealError("BAD_SUPPLY", { supply: String(info.supply), held: String(held) });
  const sellable = info.supply - held;
  if (sellable === 0n) throw new KirealError("NOTHING_SELLABLE");

  const [pools, quoted] = await Promise.all([
    deepestExact(reader, exact, sellable, skip),
    deepestHooked(reader, uniswap, hooked, sellable, skip),
  ]);
  if (pools.length + quoted.length === 0) throw noPools();

  const bytes = writeSnapshot({
    chainId: BigInt(chainId),
    block: r.block,
    timestamp,
    token: { address: token, decimals: info.decimals },
    quote: { address: others[0] as Address, decimals: QUOTE_DECIMALS[quote] },
    supply: info.supply,
    excluded,
    pools,
    hooked: quoted,
  });
  const used = new Set([...pools, ...quoted].map(({ id }) => id));
  // They come in the order in which the answers arrived, which would make two sources look different.
  skipped.sort((a, b) => byText(a.reason, b.reason) || byId(a, b));
  const skippedCounts: Partial<Record<SkipReason, number>> = {};
  for (const { reason } of skipped) skippedCounts[reason] = (skippedCounts[reason] ?? 0) + 1;
  return {
    bytes,
    meta: {
      symbol: info.symbol,
      name: info.name,
      v4Pools: r.v4Pools.filter(({ id }) => used.has(id)).sort(byId),
      skipped: skipped.slice(0, MAX_LISTED),
      skippedCounts,
      v2,
      lockedUntil: lockedUntil === null ? null : Number(lockedUntil),
    },
  };
}

const byText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const byId = (a: { readonly id: Hex }, b: { readonly id: Hex }) => byText(a.id, b.id);
const byAmount = (a: bigint, b: bigint) => (a < b ? -1 : a > b ? 1 : 0);

/** Keeps the pools with the largest `value`. Equal ones stay in the order of their IDs, so every source agrees. */
function largest<P extends { readonly id: Hex }>(
  pools: readonly P[],
  value: (pool: P) => bigint,
  count: number,
  skip: Skip,
): P[] {
  if (pools.length <= count) return [...pools];
  const ranked = pools
    .map((pool) => ({ pool, value: value(pool) }))
    .sort((a, b) => byAmount(b.value, a.value) || byId(a.pool, b.pool));
  for (const { pool } of ranked.slice(count)) skip(pool.id, "BEYOND_LIMIT");
  return ranked.slice(0, count).map(({ pool }) => pool);
}

/**
 * The pools that are worth reading in full. Anybody can open a pool for any token, so there can be thousands. A first
 * look reads the ticks next to the price of each one, and takes the liquidity beyond them as it is there. A pool that
 * only pretends to be deep, with much liquidity in a narrow range, doesn't get past it.
 */
async function candidates<P extends OpenPool>(
  reader: BlockReader,
  open: readonly P[],
  sellable: bigint,
  skip: Skip,
): Promise<P[]> {
  if (open.length <= MAX_CANDIDATES) return [...open];
  const looks = await readTicks(reader, open, Math.ceil(FIRST_LOOK_WORDS / open.length));
  // What a hook does to the fee is unknown here, so this leaves out every fee.
  const worth = new Map(looks.map((pool, i) => [open[i]?.id, pool ? sell({ ...pool, fee: 0n }, sellable).out : 0n]));
  return largest(open, ({ id }) => worth.get(id) ?? 0n, MAX_CANDIDATES, skip);
}

/** The pools that the engine computes. If there are too many, those that pay the most for the whole supply stay. */
async function deepestExact(
  reader: BlockReader,
  open: readonly OpenPool[],
  sellable: bigint,
  skip: Skip,
): Promise<PoolState[]> {
  const near = await candidates(reader, open, sellable, skip);
  const read = await readTicks(reader, near);
  const pools = read.filter((pool, i): pool is PoolState => {
    const { id, liquidity } = near[i] as OpenPool;
    const reason =
      pool === null ? "TOO_MANY_TICKS" : liquidity === 0n && pool.ticks.length === 0 ? "NO_LIQUIDITY" : null;
    if (reason) skip(id, reason);
    return reason === null;
  });
  return largest(pools, (pool) => sell(pool, sellable).out, MAX_POOLS, skip);
}

/** The pools whose hook can change a swap, with the quotes that Uniswap gives for them. */
async function deepestHooked(
  reader: BlockReader,
  contracts: UniswapContracts,
  open: readonly OpenV4Pool[],
  sellable: bigint,
  skip: Skip,
): Promise<HookedPool[]> {
  const near = await candidates(reader, open, sellable, skip);
  // The quoter doesn't take larger amounts.
  const sizes = SIZES.map((bps) => ({ bps, amount: mulDiv(sellable, BigInt(bps), BPS) })).filter(
    ({ amount }) => amount > 0n && amount <= MAX_U128,
  );
  const questions = near.map(({ key, zeroForOne }) =>
    sizes.map(({ amount }) => askV4Quoter(contracts, { pool: key, zeroForOne, amount }, QUOTE_GAS)),
  );
  // With few pools every quote may use a whole request. With many, the quotes of a pool share one.
  const alone = near.length <= MAX_POOLS;
  const units = alone ? questions.flatMap((own) => own.map((question) => [question])) : questions;
  const answers = (await reader.limited(contracts.multicall, units)).flat();
  const pools = near.map(({ id, zeroForOne, sqrtPrice }, i): HookedPool => {
    const own = answers.slice(i * sizes.length, (i + 1) * sizes.length);
    const quotes = sizes.flatMap(({ bps }, n) => (own[n]?.ok ? [[bps, own[n].value] as const] : []));
    return { id, zeroForOne, sqrtPrice, quotes: new Map(quotes) };
  });
  // A hook may hold liquidity that the pool itself doesn't show. If it also pays for nothing, the pool is empty.
  const alive = pools.filter(({ id, quotes }, i) => {
    const empty = quotes.size === 0 && near[i]?.liquidity === 0n;
    if (empty) skip(id, "NO_LIQUIDITY");
    return !empty;
  });
  const best = ({ quotes }: HookedPool) => [...quotes.values()].reduce((most, out) => (out > most ? out : most), 0n);
  return largest(alive, best, MAX_POOLS, skip);
}

async function findV2Pair(
  reader: BlockReader,
  { v2Factory }: UniswapContracts,
  token: Address,
  others: readonly Address[],
): Promise<V2Pair | null> {
  const other = others.find((address) => address !== ETH);
  if (v2Factory === null || other === undefined) return null;
  const [found = ETH] = await reader.all([ask(v2Factory, v2FactoryAbi, "getPair", [token, other])]);
  const pair = found.toLowerCase() as Address;
  if (pair === ETH) return null;
  const [reserves = [0n, 0n]] = await reader.all([ask(pair, v2PairAbi, "getReserves", [])]);
  const reserve = token < other ? reserves[1] : reserves[0];
  return reserve === 0n ? null : { pair, reserve };
}
