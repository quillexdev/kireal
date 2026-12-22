import { fail, MAX_U128, mulDiv, Q96 } from "./int.ts";
import { swapStep } from "./step.ts";
import {
  MAX_SQRT_PRICE,
  MAX_TICK,
  MIN_SQRT_PRICE,
  MIN_TICK,
  nextBoundary,
  sqrtPriceAtTick,
  tickAtSqrtPrice,
} from "./ticks.ts";
import type { PoolState } from "./types.ts";

/**
 * Sells `amountIn` into one pool, or as much as the pool can absorb. `used` is what went in, with the fee. The sale
 * stops when the price reaches `limit`, which is the end of all prices unless somebody names another one.
 */
export function sell(
  pool: PoolState,
  amountIn: bigint,
  limit = pool.zeroForOne ? MIN_SQRT_PRICE + 1n : MAX_SQRT_PRICE - 1n,
): { used: bigint; out: bigint; state: PoolState } {
  const { zeroForOne } = pool;
  let { sqrtPrice, tick, liquidity } = pool;
  let left = amountIn;
  let out = 0n;
  while (left > 0n && sqrtPrice !== limit) {
    const boundary = nextBoundary(pool.ticks, tick, pool.spacing, zeroForOne);
    const boundaryTick = Math.max(MIN_TICK, Math.min(MAX_TICK, boundary.tick));
    const edge = sqrtPriceAtTick(boundaryTick);
    const target = zeroForOne ? (edge > limit ? edge : limit) : edge < limit ? edge : limit;
    const start = sqrtPrice;
    const step = swapStep(sqrtPrice, target, liquidity, left, pool.fee);
    sqrtPrice = step.next;
    left -= step.amountIn + step.fee;
    out += step.amountOut;
    if (sqrtPrice === edge) {
      if (boundary.initialized) {
        liquidity += zeroForOne ? -boundary.net : boundary.net;
        if (liquidity < 0n || liquidity > MAX_U128) fail("BAD_LIQUIDITY");
      }
      tick = zeroForOne ? boundaryTick - 1 : boundaryTick;
    } else if (sqrtPrice !== start) {
      tick = tickAtSqrtPrice(sqrtPrice);
    }
  }
  return { used: amountIn - left, out, state: { ...pool, sqrtPrice, tick, liquidity } };
}

/** The value of `amount` at the pool's current price, rounded down, before fees. */
export function spotValue(pool: Pick<PoolState, "sqrtPrice" | "zeroForOne">, amount: bigint): bigint {
  const p = pool.sqrtPrice;
  return pool.zeroForOne ? mulDiv(mulDiv(amount, p, Q96), p, Q96) : mulDiv(mulDiv(amount, Q96, p), Q96, p);
}
