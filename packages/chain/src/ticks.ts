import { MAX_TICK, MAX_TICKS, type PoolState, sqrtPriceAtTick } from "@kireal/engine";
import type { BlockReader, Call } from "./multicall.ts";
import { inSteps } from "./steps.ts";

/** A pool that the engine can compute once its ticks are known. */
export interface OpenPool extends Omit<PoolState, "ticks"> {
  /** Questions whose answers, put together, are these words of the pool's tick bitmap, in this order. */
  readonly bitmaps: (words: readonly number[]) => Call<readonly bigint[]>[];
  /** Questions whose answers, put together, are the liquidityNet of these ticks, in this order. */
  readonly nets: (ticks: readonly number[]) => Call<readonly bigint[]>[];
}
type Position = Pick<PoolState, "tick" | "spacing" | "zeroForOne">;

/**
 * The words of the tick bitmap from the current price to the last price that a sale can reach, ascending. With `most`,
 * only that many of them: the ones next to the current price.
 */
export function wordsAhead({ tick, spacing, zeroForOne }: Position, most = Number.POSITIVE_INFINITY): number[] {
  const here = Math.floor(tick / spacing);
  const last = Math.floor(MAX_TICK / spacing);
  // The tick at the current price counts when the price falls, but not when it rises.
  const [from, to] = zeroForOne
    ? [Math.floor(-last / 256), Math.floor(here / 256)]
    : [Math.floor((here + 1) / 256), Math.floor(last / 256)];
  const count = Math.max(0, Math.min(most, to - from + 1));
  const first = zeroForOne ? to - count + 1 : from;
  return Array.from({ length: count }, (_, i) => first + i);
}

/** The ticks that one word marks as initialized, ascending. Those behind the current price are left out. */
export function ticksIn(word: number, flags: bigint, { tick, spacing, zeroForOne }: Position): number[] {
  const found: number[] = [];
  for (let bit = 0, left = flags; left > 0n; bit++, left >>= 1n) {
    if ((left & 1n) === 0n) continue;
    const at = (word * 256 + bit) * spacing;
    if (zeroForOne ? at <= tick : at > tick) found.push(at);
  }
  return found;
}

/** A pool as far as somebody has looked, from the current price on. */
export interface Look {
  readonly state: PoolState;
  /** Up to this price nothing is missing. Null if there is nothing more to see. */
  readonly end: bigint | null;
}

/**
 * Reads the ticks that a sale could reach, for all pools at once. With `most`, it reads only that many words of each
 * bitmap and only that many ticks, beginning at the current price. A pool with more ticks than a snapshot may hold
 * gets null.
 */
export async function look(
  reader: BlockReader,
  pools: readonly OpenPool[],
  most = Number.POSITIVE_INFINITY,
): Promise<(Look | null)[]> {
  const ahead = await inSteps(pools, (pool) => ({ pool, words: wordsAhead(pool, most) }));
  const bitmaps = await inSteps(ahead, ({ pool, words }) => pool.bitmaps(words));
  const flags = (await reader.all(bitmaps.flat())).flat();
  let next = 0;
  const marked = await inSteps(ahead, ({ pool, words }) => {
    const all = words.flatMap((word) => ticksIn(word, flags[next++] as bigint, pool));
    if (all.length > MAX_TICKS) return { pool, ticks: null, end: null };
    const ticks = pool.zeroForOne ? all.slice(-most) : all.slice(0, most);
    return { pool, ticks, end: ticks.length < all.length ? farthest(pool, ticks) : lastTick(pool, words) };
  });
  const questions = await inSteps(marked, ({ pool, ticks }) => pool.nets(ticks ?? []));
  const nets = (await reader.all(questions.flat())).flat();
  next = 0;
  return inSteps(marked, ({ pool: { bitmaps: _, nets: __, ...pool }, ticks, end }) => {
    if (ticks === null) return null;
    const state = { ...pool, ticks: ticks.map((tick) => ({ tick, net: nets[next++] as bigint })) };
    return { state, end: end === null ? null : sqrtPriceAtTick(end) };
  });
}

const farthest = ({ zeroForOne }: Position, ticks: readonly number[]) =>
  (zeroForOne ? ticks[0] : ticks.at(-1)) as number;

/** The last tick that these words know about, or null if they are all that the pool has in this direction. */
function lastTick({ spacing, zeroForOne }: Position, words: readonly number[]): number | null {
  const word = zeroForOne ? words[0] : words.at(-1);
  if (word === undefined) return null;
  const last = Math.floor(MAX_TICK / spacing);
  const at = zeroForOne ? word * 256 : word * 256 + 255;
  return (zeroForOne ? at <= -last : at >= last) ? null : at * spacing;
}

/** Every tick that a sale could reach, for all pools at once. A pool with too many of them gets null. */
export async function readTicks(reader: BlockReader, pools: readonly OpenPool[]): Promise<(PoolState | null)[]> {
  return (await look(reader, pools)).map((seen) => seen?.state ?? null);
}
