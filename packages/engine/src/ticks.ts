import { fail, MAX_U256 } from "./int.ts";
import type { TickRow } from "./types.ts";

export const MIN_TICK = -887272;
export const MAX_TICK = 887272;
export const MIN_SQRT_PRICE = 4295128739n;
export const MAX_SQRT_PRICE = 1461446703485210103287273052203988822378723970342n;

/** 2^128 / 1.0001^(2^i / 2), as in Uniswap's TickMath. */
const FACTORS: readonly bigint[] = [
  0xfffcb933bd6fad37aa2d162d1a594001n,
  0xfff97272373d413259a46990580e213an,
  0xfff2e50f5f656932ef12357cf3c7fdccn,
  0xffe5caca7e10e4e61c3624eaa0941cd0n,
  0xffcb9843d60f6159c9db58835c926644n,
  0xff973b41fa98c081472e6896dfb254c0n,
  0xff2ea16466c96a3843ec78b326b52861n,
  0xfe5dee046a99a2a811c461f1969c3053n,
  0xfcbe86c7900a88aedcffc83b479aa3a4n,
  0xf987a7253ac413176f2b074cf7815e54n,
  0xf3392b0822b70005940c7a398e4b70f3n,
  0xe7159475a2c29b7443b29c7fa6e889d9n,
  0xd097f3bdfd2022b8845ad8f792aa5825n,
  0xa9f746462d870fdf8a65dc1f90e061e5n,
  0x70d869a156d2a1b890bb3df62baf32f7n,
  0x31be135f97d08fd981231505542fcfa6n,
  0x9aa508b5b7a84e1c677de54f3e99bc9n,
  0x5d6af8dedb81196699c329225ee604n,
  0x2216e584f5fa1ea926041bedfe98n,
  0x48a170391f7dc42444e8fa2n,
];

/** A full sale visits the same boundaries many times. */
const priceCache = new Map<number, bigint>();
const PRICE_CACHE_LIMIT = 100_000;

export function sqrtPriceAtTick(tick: number): bigint {
  const known = priceCache.get(tick);
  if (known !== undefined) return known;
  const abs = Math.abs(tick);
  if (!Number.isInteger(tick) || abs > MAX_TICK) fail("BAD_TICK");
  let price = 1n << 128n;
  for (const [i, factor] of FACTORS.entries()) if (abs & (1 << i)) price = (price * factor) >> 128n;
  if (tick > 0) price = MAX_U256 / price;
  price = (price + 0xffffffffn) >> 32n;
  if (priceCache.size < PRICE_CACHE_LIMIT) priceCache.set(tick, price);
  return price;
}

/** The greatest tick whose price is at most `sqrtPrice`. Same result as Uniswap's logarithm. */
export function tickAtSqrtPrice(sqrtPrice: bigint): number {
  if (sqrtPrice < MIN_SQRT_PRICE || sqrtPrice >= MAX_SQRT_PRICE) fail("BAD_PRICE");
  let low = MIN_TICK;
  let high = MAX_TICK - 1;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (sqrtPriceAtTick(middle) <= sqrtPrice) low = middle;
    else high = middle - 1;
  }
  return low;
}

export interface Boundary {
  readonly tick: number;
  readonly net: bigint;
  readonly initialized: boolean;
}

/**
 * Where the next step ends. Uniswap looks for an initialized tick inside one word of 256 tick spacings, and stops at
 * the edge of that word when there is none. Every stop rounds, so the empty ones matter too.
 */
export function nextBoundary(ticks: readonly TickRow[], tick: number, spacing: number, zeroForOne: boolean): Boundary {
  // Division rounds down, also for negative ticks. Upwards, the search starts one spacing further.
  const compressed = Math.floor(tick / spacing) + (zeroForOne ? 0 : 1);
  const word = Math.floor(compressed / 256);
  const from = compressed * spacing;
  // `ticks` ascends, so a binary search finds the nearest one on the right side of `from`.
  let low = 0;
  let high = ticks.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    const at = (ticks[middle] as TickRow).tick;
    if (zeroForOne ? at <= from : at < from) low = middle + 1;
    else high = middle;
  }
  const near = ticks[zeroForOne ? low - 1 : low];
  if (near && Math.floor(near.tick / spacing / 256) === word)
    return { tick: near.tick, net: near.net, initialized: true };
  const edge = zeroForOne ? word * 256 : word * 256 + 255;
  return { tick: edge * spacing, net: 0n, initialized: false };
}
