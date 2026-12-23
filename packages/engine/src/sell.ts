import { fail, MAX_I256, MAX_U128, mulDiv, Q96 } from "./int.ts";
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

/** The end of a price range on a pool's way: the pool there, and what a sale from the start has given and got. */
interface Stop {
  readonly sqrtPrice: bigint;
  readonly tick: number;
  readonly liquidity: bigint;
  readonly used: bigint;
  readonly out: bigint;
}
/** Where a pool is on its way: at `stops[at]`, or if it isn't there exactly, between that stop and the next one. */
interface Place {
  readonly stops: Stop[];
  readonly at: number;
  readonly isExact: boolean;
}
/**
 * Whoever sells through a whole price range pays the same for it and gets the same, whatever the size of the sale. So
 * a pool remembers the ranges that sales have gone through, and the next sale starts at the end of the last one that it
 * gets through too. A report sells into a pool hundreds of times, and a pool can have more than 20,000 ranges.
 */
const places = new WeakMap<PoolState, Place>();

/** The last stop, from `low` on, that a sale gets past if it can give `used` from the start. */
function lastBefore(stops: readonly Stop[], low: number, used: bigint): number {
  let last = low;
  let high = stops.length - 1;
  while (last < high) {
    const middle = Math.ceil((last + high) / 2);
    if ((stops[middle] as Stop).used < used) last = middle;
    else high = middle - 1;
  }
  return last;
}
const endOf = (zeroForOne: boolean): bigint => (zeroForOne ? MIN_SQRT_PRICE + 1n : MAX_SQRT_PRICE - 1n);

/**
 * Sells `amountIn` into one pool, or as much as the pool can absorb. `used` is what went in, with the fee. The sale
 * stops when the price reaches `limit`, which is the end of all prices unless somebody names another one.
 */
export function sell(
  pool: PoolState,
  amountIn: bigint,
  limit: bigint = endOf(pool.zeroForOne),
): { used: bigint; out: bigint; state: PoolState } {
  const { zeroForOne } = pool;
  let { sqrtPrice, tick, liquidity } = pool;
  let left = amountIn;
  let out = 0n;
  const beginning = (): Place => ({ stops: [{ sqrtPrice, tick, liquidity, used: 0n, out: 0n }], at: 0, isExact: true });
  // A sale with a limit of its own ends in the middle of the way, so it neither uses nor leaves any stops.
  const isWhole = limit === endOf(zeroForOne);
  const place = (isWhole && places.get(pool)) || beginning();
  if (isWhole) places.set(pool, place);
  let { stops, at, isExact } = place;
  while (left > 0n && sqrtPrice !== limit) {
    if (isExact && at < stops.length - 1) {
      if (left > MAX_I256) fail("OVERFLOW");
      const from = stops[at] as Stop;
      at = lastBefore(stops, at, from.used + left);
      const to = stops[at] as Stop;
      left -= to.used - from.used;
      out += to.out - from.out;
      ({ sqrtPrice, tick, liquidity } = to);
    }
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
      at += 1;
      if (at === stops.length) {
        const last = stops[at - 1] as Stop;
        const used = last.used + step.amountIn + step.fee;
        // From the middle of a range, nobody knows what the whole range takes. Then a new way begins here.
        if (isExact) stops.push({ sqrtPrice, tick, liquidity, used, out: last.out + step.amountOut });
        else ({ stops, at } = beginning());
      }
      isExact = true;
    } else {
      if (sqrtPrice !== start) tick = tickAtSqrtPrice(sqrtPrice);
      isExact = false;
    }
  }
  const state = { ...pool, sqrtPrice, tick, liquidity };
  if (isWhole) places.set(state, { stops, at, isExact });
  return { used: amountIn - left, out, state };
}

/** The value of `amount` at the pool's current price, rounded down, before fees. */
export function spotValue(pool: Pick<PoolState, "sqrtPrice" | "zeroForOne">, amount: bigint): bigint {
  const p = pool.sqrtPrice;
  return pool.zeroForOne ? mulDiv(mulDiv(amount, p, Q96), p, Q96) : mulDiv(mulDiv(amount, Q96, p), Q96, p);
}
