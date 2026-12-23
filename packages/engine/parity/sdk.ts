import { createRequire } from "node:module";
import type * as CoreTypes from "@uniswap/sdk-core";
import type * as SdkTypes from "@uniswap/v3-sdk";
import type JsbiType from "jsbi";
import { MAX_TICK, MIN_TICK, type PoolState } from "../src/index.ts";

// Load everything through one chain, so that the SDK and these tests share one copy of jsbi.
const require = createRequire(import.meta.url);
const inside = createRequire(require.resolve("@uniswap/v3-sdk"));
export const sdk = require("@uniswap/v3-sdk") as typeof SdkTypes;
export const core = inside("@uniswap/sdk-core") as typeof CoreTypes;
const loaded = inside("jsbi") as typeof JsbiType & { default?: typeof JsbiType };
export const JSBI = loaded.default ?? loaded;

export const toJsbi = (value: bigint) => JSBI.BigInt(value.toString());
export const fromJsbi = (value: { toString(): string }) => BigInt(value.toString());

/** Where a sale ends: what it pays, and the pool after it. */
export interface End {
  readonly out: bigint;
  readonly sqrtPrice: bigint;
  readonly tick: number;
  readonly liquidity: bigint;
}

/**
 * Sells into a pool of a snapshot with the function that the SDK's own Pool uses. A Pool only knows the four usual
 * fees, and wants all ticks. A snapshot has any fee, and only the ticks in the direction of the sale.
 */
export async function sellWithSdk(pool: PoolState, amount: bigint): Promise<End> {
  const { zeroForOne } = pool;
  // The SDK can't read an empty list, and no sale comes to the tick behind it.
  const behind = { tick: zeroForOne ? MAX_TICK : MIN_TICK, net: 0n };
  const ticks = (zeroForOne ? [...pool.ticks, behind] : [behind, ...pool.ticks]).map(({ tick, net }) => {
    const liquidityNet = toJsbi(net);
    return new sdk.Tick({ index: tick, liquidityGross: net < 0n ? toJsbi(-net) : liquidityNet, liquidityNet });
  });
  const { amountCalculated, sqrtRatioX96, liquidity, tickCurrent } = await sdk.v3Swap(
    toJsbi(pool.fee),
    toJsbi(pool.sqrtPrice),
    pool.tick,
    toJsbi(pool.liquidity),
    pool.spacing,
    {
      getTick: async (tick) => sdk.TickList.getTick(ticks, tick),
      nextInitializedTickWithinOneWord: async (tick, isDown, spacing) =>
        sdk.TickList.nextInitializedTickWithinOneWord(ticks, tick, isDown, spacing),
    },
    zeroForOne,
    toJsbi(amount),
  );
  return {
    out: -fromJsbi(amountCalculated),
    sqrtPrice: fromJsbi(sqrtRatioX96),
    tick: tickCurrent,
    liquidity: fromJsbi(liquidity),
  };
}
