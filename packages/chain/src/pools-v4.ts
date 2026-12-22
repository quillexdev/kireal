import { type Address, type Hex, MAX_U128, PIPS } from "@kireal/engine";
import { encodeAbiParameters, keccak256, type PublicClient, parseAbiParameters } from "viem";
import { poolManagerAbi, poolStorageAbi } from "./abis.ts";
import { type ChainConfig, ETH, type QuoteAsset, quoteTokens, type UniswapContracts } from "./config.ts";
import type { LogReader } from "./logs.ts";
import { ask, type BlockReader, type Call, mapped } from "./multicall.ts";
import { inSteps } from "./steps.ts";
import type { OpenPool } from "./ticks.ts";

/** What identifies a v4 pool. Its ID is the hash of these five values. */
export interface V4PoolKey {
  readonly currency0: Address;
  readonly currency1: Address;
  readonly fee: number;
  readonly tickSpacing: number;
  readonly hooks: Address;
}
export interface V4Pool extends V4PoolKey {
  readonly id: Hex;
}
const KEY = parseAbiParameters("address, address, uint24, int24, address");

export function v4PoolId(key: V4PoolKey): Hex {
  return keccak256(encodeAbiParameters(KEY, [key.currency0, key.currency1, key.fee, key.tickSpacing, key.hooks]));
}

/** Whether a token could be sold in this pool for something that Kireal reports: ETH, WETH or USDG. */
export function hasQuoteAsset(pool: Pick<V4PoolKey, "currency0" | "currency1">, contracts: UniswapContracts): boolean {
  const quotes = [ETH, contracts.weth, contracts.usdg];
  return quotes.includes(pool.currency0) || quotes.includes(pool.currency1);
}

// Where PoolManager keeps its pools, and the parts of each one, as in v4-core's StateLibrary. StateView reads the same
// slots one at a time. Here one call reads thousands, which is what makes tokens with hundreds of pools possible.
const POOLS = 6n;
const LIQUIDITY = 3n;
const TICKS = 4n;
const BITMAP = 5n;
const SLOTS_PER_CALL = 3_000;
const SLOT_GAS = 3_500;

const word = (value: bigint) => BigInt.asUintN(256, value).toString(16).padStart(64, "0");
/** The slots in which Solidity keeps `mapping[key]`, for each key. */
function entries(keys: readonly bigint[], mapping: bigint): bigint[] {
  const last = word(mapping);
  return keys.map((key) => BigInt(keccak256(`0x${word(key)}${last}`)));
}

/** Questions whose answers, put together, are the contents of these storage slots, in this order. */
function slots(poolManager: Address, wanted: readonly bigint[]): Call<readonly bigint[]>[] {
  const parts = Array.from({ length: Math.ceil(wanted.length / SLOTS_PER_CALL) }, (_, i) =>
    wanted.slice(i * SLOTS_PER_CALL, (i + 1) * SLOTS_PER_CALL),
  );
  return parts.map((part) => {
    const names = part.map((slot): Hex => `0x${word(slot)}`);
    return mapped(ask(poolManager, poolStorageAbi, "extsload", [names], 20_000 + part.length * SLOT_GAS), (values) => {
      if (values.length !== part.length) throw new Error("PoolManager left out a slot");
      return values.map(BigInt);
    });
  });
}

/** The whole fee of a swap: the protocol takes its share first, then the liquidity providers take theirs of the rest. */
export function swapFee(protocolFees: bigint, lpFee: bigint, zeroForOne: boolean): bigint {
  const protocolFee = zeroForOne ? protocolFees & 0xfffn : protocolFees >> 12n;
  return protocolFee + lpFee - (protocolFee * lpFee) / PIPS;
}

/** The price, the liquidity and the fee of v4 pools, for selling `token` in them. */
export async function openV4Pools<P extends V4Pool>(
  reader: BlockReader,
  poolManager: Address,
  token: Address,
  pools: readonly P[],
): Promise<(OpenPool & { readonly key: P })[]> {
  const places = await inSteps(pools, ({ id }) => entries([BigInt(id)], POOLS)[0] as bigint);
  const values = (
    await reader.all(
      slots(
        poolManager,
        places.flatMap((at) => [at, at + LIQUIDITY]),
      ),
    )
  ).flat();
  return pools.map((key, i) => {
    const at = places[i] as bigint;
    const slot0 = values[2 * i] as bigint;
    const zeroForOne = key.currency0 === token;
    return {
      kind: "v4",
      id: key.id,
      key,
      zeroForOne,
      sqrtPrice: BigInt.asUintN(160, slot0),
      tick: Number(BigInt.asIntN(24, slot0 >> 160n)),
      liquidity: (values[2 * i + 1] as bigint) & MAX_U128,
      fee: swapFee(BigInt.asUintN(24, slot0 >> 184n), BigInt.asUintN(24, slot0 >> 208n), zeroForOne),
      spacing: key.tickSpacing,
      bitmaps: (words) => slots(poolManager, entries(words.map(BigInt), at + BITMAP)),
      // The upper half of a tick's first slot is its liquidityNet.
      nets: (ticks) =>
        slots(poolManager, entries(ticks.map(BigInt), at + TICKS)).map((call) =>
          mapped(call, (found) => found.map((value) => BigInt.asIntN(128, value >> 128n))),
        ),
    };
  });
}

/** Finds a token's v4 pools for one asset without an index, in the events of PoolManager. */
export async function findV4Pools(
  reader: LogReader,
  { uniswap, poolManagerBlock }: ChainConfig,
  token: Address,
  quote: QuoteAsset,
  to: bigint,
  signal: AbortSignal,
): Promise<V4Pool[]> {
  const others = [...quoteTokens(uniswap, quote)];
  const found: V4Pool[] = [];
  for (const args of [
    { currency0: token, currency1: others },
    { currency0: others, currency1: token },
  ]) {
    const query = { address: uniswap.poolManager, events: poolManagerAbi, args };
    for (const { args: pool } of await reader.readAll(query, poolManagerBlock, to, signal)) found.push(poolOf(pool));
  }
  return found;
}

/** The same for a few blocks that an index hasn't read yet, in one request. */
export async function newV4Pools(
  c: PublicClient,
  { uniswap }: Pick<ChainConfig, "uniswap">,
  token: Address,
  quote: QuoteAsset,
  from: bigint,
  to: bigint,
): Promise<V4Pool[]> {
  const others = quoteTokens(uniswap, quote);
  const either = [token, ...others];
  const [event] = poolManagerAbi;
  const args = { currency0: either, currency1: either };
  const logs = await c.getLogs({
    address: uniswap.poolManager,
    event,
    args,
    fromBlock: from,
    toBlock: to,
    strict: true,
  });
  return logs
    .map(({ args }) => poolOf(args))
    .filter(
      ({ currency0: a, currency1: b }) => (a === token && others.includes(b)) || (b === token && others.includes(a)),
    );
}

function poolOf(created: V4Pool): V4Pool {
  const lower = (address: string) => address.toLowerCase() as Address;
  return {
    id: created.id,
    currency0: lower(created.currency0),
    currency1: lower(created.currency1),
    fee: created.fee,
    tickSpacing: created.tickSpacing,
    hooks: lower(created.hooks),
  };
}
