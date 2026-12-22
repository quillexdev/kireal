import { type Address, type Hex, MAX_U128, PIPS } from "@kireal/engine";
import { encodeAbiParameters, keccak256, type PublicClient, parseAbiParameters } from "viem";
import { poolManagerAbi, poolStorageAbi } from "./abis.ts";
import { type ChainConfig, ETH, type QuoteAsset, quoteTokens, type UniswapContracts } from "./config.ts";
import { ask, type BlockReader, type Call, mapped } from "./multicall.ts";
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
const SLOTS_PER_CALL = 4_000;
const SLOT_GAS = 3_500;

const word = (value: bigint) => BigInt.asUintN(256, value).toString(16).padStart(64, "0");
/** The slot in which Solidity keeps `mapping[key]`. */
const entry = (key: bigint, mapping: bigint) => BigInt(keccak256(`0x${word(key)}${word(mapping)}`));
const slotOf = (id: Hex) => entry(BigInt(id), POOLS);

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
  const places = pools.map(({ id }) => slotOf(id));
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
      bitmaps: (words) =>
        slots(
          poolManager,
          words.map((n) => entry(BigInt(n), at + BITMAP)),
        ),
      // The upper half of a tick's first slot is its liquidityNet.
      nets: (ticks) =>
        slots(
          poolManager,
          ticks.map((tick) => entry(BigInt(tick), at + TICKS)),
        ).map((call) => mapped(call, (found) => found.map((value) => BigInt.asIntN(128, value >> 128n)))),
    };
  });
}

/**
 * Finds a token's v4 pools for one asset without an index, in the events of PoolManager. The RPC has to allow long
 * ranges for a query about one token. If it doesn't, ranges get shorter until it does.
 */
export async function findV4Pools(
  client: PublicClient,
  { uniswap, poolManagerBlock }: ChainConfig,
  token: Address,
  quote: QuoteAsset,
  to: bigint,
): Promise<V4Pool[]> {
  const others = [...quoteTokens(uniswap, quote)];
  const [event] = poolManagerAbi;
  const read = async (from: bigint, until: bigint): Promise<V4Pool[]> => {
    const query = (args: { currency0: Address | Address[]; currency1: Address | Address[] }) =>
      client.getLogs({ address: uniswap.poolManager, event, args, fromBlock: from, toBlock: until, strict: true });
    try {
      const logs = await Promise.all([
        query({ currency0: token, currency1: others }),
        query({ currency0: others, currency1: token }),
      ]);
      return logs.flat().map(({ args }) => ({
        id: args.id,
        currency0: args.currency0.toLowerCase() as Address,
        currency1: args.currency1.toLowerCase() as Address,
        fee: args.fee,
        tickSpacing: args.tickSpacing,
        hooks: args.hooks.toLowerCase() as Address,
      }));
    } catch (error) {
      if (until - from < 1_000n) throw error;
      const middle = (from + until) / 2n;
      return [...(await read(from, middle)), ...(await read(middle + 1n, until))];
    }
  };
  const found: V4Pool[] = [];
  const STEP = 10_000_000n;
  for (let from = poolManagerBlock; from <= to; from += STEP) {
    found.push(...(await read(from, from + STEP - 1n < to ? from + STEP - 1n : to)));
  }
  return found;
}
