import {
  type Address,
  type Hex,
  KirealError,
  MAX_SQRT_PRICE,
  MIN_SQRT_PRICE,
  PIPS,
  writeSnapshot,
} from "@kireal/engine";
import type { PublicClient } from "viem";
import { v2FactoryAbi, v2PairAbi } from "./abis.ts";
import { byId, type Skip, type SkippedPool, type SkipReason } from "./choose.ts";
import {
  type ChainConfig,
  ETH,
  QUOTE_DECIMALS,
  type QuoteAsset,
  quoteTokens,
  type UniswapContracts,
} from "./config.ts";
import { deepestExact } from "./exact.ts";
import { type KnownLocks, readExcluded } from "./excluded.ts";
import { deepestHooked } from "./hooked.ts";
import { hookChangesSwaps } from "./hooks.ts";
import { ask, BlockReader, type RequestBudget } from "./multicall.ts";
import { findV3Pools, openV3Pools } from "./pools-v3.ts";
import { openV4Pools, type V4Pool } from "./pools-v4.ts";
import { readToken } from "./token.ts";

/** Of a token's v4 pools, so many are looked at. Those that somebody opens later can't make a report impossible. */
const MAX_KNOWN = 20_000;
/** How many of the pools that were left out are listed one by one. */
const MAX_LISTED = 100;
/** The most telling reasons come first, because the list can be cut. */
const REASONS: readonly SkipReason[] = [
  "TOO_MANY_TICKS",
  "REFUSED",
  "EDGE_PRICE",
  "FULL_FEE",
  "NO_LIQUIDITY",
  "BEYOND_LIMIT",
];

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
  /**
   * The v4 pools that have the token on one side and the asset on the other, from an index or from findV4Pools. The
   * oldest one comes first, which only matters if there are very many.
   */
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
export interface BuiltSnapshot {
  readonly bytes: Uint8Array;
  readonly meta: SnapshotMeta;
  /** Which block the node had at this height. Everything else is only read by the block's number. */
  readonly blockHash: Hex;
}

/** Reads everything that a report about selling `token` for `quote` needs, at one block (docs/04 section 2). */
export async function buildSnapshot(c: PublicClient, r: SnapshotRequest): Promise<BuiltSnapshot> {
  const { token, quote } = r;
  const { chainId, uniswap } = r.config;
  const others = quoteTokens(uniswap, quote);
  // WETH can't be sold for ETH, nor USDG for USDG.
  if (others.length === 0 || others.includes(token)) throw new KirealError("NO_POOLS", { quote });

  const reader = new BlockReader(c, r.block, r.budget);
  const [{ hash: blockHash, timestamp }, info, v3Pools, v4Pools, v2] = await Promise.all([
    reader.header(),
    readToken(reader, token),
    findV3Pools(reader, uniswap, token),
    openV4Pools(reader, uniswap.poolManager, token, r.v4Pools.slice(0, MAX_KNOWN)),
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
  for (const { id } of r.v4Pools.slice(MAX_KNOWN)) skip(id, "BEYOND_LIMIT");
  // A pool without a price doesn't exist yet at this block, or nobody has opened it.
  const openV4 = v4Pools.filter(({ sqrtPrice }) => sqrtPrice !== 0n);
  // The price and the fee that such a pool names don't have to be the ones that its hook uses.
  const hooked = openV4.filter(({ key }) => hookChangesSwaps(key.hooks));
  const plain = [
    ...openV3.filter(({ sqrtPrice }) => sqrtPrice !== 0n),
    ...openV4.filter(({ key }) => !hookChangesSwaps(key.hooks)),
  ];
  const exact = plain.filter(({ id, sqrtPrice, fee }) => {
    const reason =
      sqrtPrice <= MIN_SQRT_PRICE || sqrtPrice >= MAX_SQRT_PRICE ? "EDGE_PRICE" : fee >= PIPS ? "FULL_FEE" : null;
    if (reason) skip(id, reason);
    return reason === null;
  });
  const countOf = (reason: SkipReason) => skipped.filter((pool) => pool.reason === reason).length;
  const noPools = () =>
    new KirealError(countOf("TOO_MANY_TICKS") > 0 ? "TOO_MANY_TICKS" : "NO_POOLS", {
      quote,
      v2Pair: v2?.pair ?? null,
      refused: countOf("REFUSED"),
    });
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
  skipped.sort((a, b) => REASONS.indexOf(a.reason) - REASONS.indexOf(b.reason) || byId(a, b));
  const skippedCounts = Object.fromEntries(
    REASONS.flatMap((reason) => (countOf(reason) > 0 ? [[reason, countOf(reason)]] : [])),
  );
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
    blockHash,
  };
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
