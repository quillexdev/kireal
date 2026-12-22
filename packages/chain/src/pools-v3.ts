import type { Address } from "@kireal/engine";
import { v3FactoryAbi, v3PoolAbi } from "./abis.ts";
import { ETH, type QuoteAsset, quoteTokens, type UniswapContracts } from "./config.ts";
import { ask, type BlockReader, mapped } from "./multicall.ts";
import type { OpenPool } from "./ticks.ts";

/** Fee tiers that Uniswap has used on some chain. A factory only has pools for the ones that were enabled there. */
export const KNOWN_FEES = [100, 200, 300, 400, 500, 2500, 3000, 10000, 20000] as const;
/** `ticks` reads four slots of storage. */
const TICK_GAS = 20_000;

export interface V3Pool {
  readonly address: Address;
  readonly quote: QuoteAsset;
  readonly quoteToken: Address;
  readonly fee: number;
  readonly spacing: number;
}

/** Every v3 pool in which this token can be sold for WETH or USDG. */
export async function findV3Pools(reader: BlockReader, contracts: UniswapContracts, token: Address): Promise<V3Pool[]> {
  const factory = contracts.v3Factory;
  const places = (["ETH", "USDG"] as const).flatMap((quote) =>
    quoteTokens(contracts, quote)
      .filter((quoteToken) => quoteToken !== ETH && quoteToken !== token)
      .flatMap((quoteToken) => KNOWN_FEES.map((fee) => ({ quote, quoteToken, fee }))),
  );
  const [spacings, addresses] = await Promise.all([
    reader.all(KNOWN_FEES.map((fee) => ask(factory, v3FactoryAbi, "feeAmountTickSpacing", [fee]))),
    reader.all(places.map(({ quoteToken, fee }) => ask(factory, v3FactoryAbi, "getPool", [token, quoteToken, fee]))),
  ]);
  return places.flatMap((place, i) => {
    const address = (addresses[i] as Address).toLowerCase() as Address;
    const spacing = spacings[KNOWN_FEES.indexOf(place.fee)] as number;
    return address === ETH ? [] : [{ ...place, address, spacing }];
  });
}

/** The price and the liquidity of v3 pools, for selling `token` in them. */
export async function openV3Pools(reader: BlockReader, token: Address, pools: readonly V3Pool[]): Promise<OpenPool[]> {
  const [slots, liquidity] = await Promise.all([
    reader.all(pools.map(({ address }) => ask(address, v3PoolAbi, "slot0", []))),
    reader.all(pools.map(({ address }) => ask(address, v3PoolAbi, "liquidity", []))),
  ]);
  return pools.map(({ address, quoteToken, fee, spacing }, i) => {
    const [sqrtPrice, tick] = slots[i] as (typeof slots)[number];
    return {
      kind: "v3",
      id: address,
      zeroForOne: token < quoteToken,
      sqrtPrice,
      tick,
      liquidity: liquidity[i] as bigint,
      fee: BigInt(fee),
      spacing,
      bitmaps: (words) =>
        words.map((word) => mapped(ask(address, v3PoolAbi, "tickBitmap", [word]), (flags) => [flags])),
      nets: (ticks) =>
        ticks.map((at) =>
          mapped(ask(address, v3PoolAbi, "ticks", [at], TICK_GAS), ([, liquidityNet]) => [liquidityNet]),
        ),
    };
  });
}
