import { MAX_TICK, MAX_TICKS, type PoolState } from "@kireal/engine";
import type { BlockReader, Call } from "./multicall.ts";

/** A pool that the engine can compute once its ticks are known. */
export interface OpenPool extends Omit<PoolState, "ticks"> {
  /** Questions whose answers, put together, are these words of the pool's tick bitmap, in this order. */
  readonly bitmaps: (words: readonly number[]) => Call<readonly bigint[]>[];
  /** Questions whose answers, put together, are the liquidityNet of these ticks, in this order. */
  readonly nets: (ticks: readonly number[]) => Call<readonly bigint[]>[];
}
type Position = Pick<PoolState, "tick" | "spacing" | "zeroForOne">;

/** The words of the tick bitmap from the current price to the last price that a sale can reach, ascending. */
export function wordsAhead({ tick, spacing, zeroForOne }: Position): number[] {
  const here = Math.floor(tick / spacing);
  const last = Math.floor(MAX_TICK / spacing);
  // The tick at the current price counts when the price falls, but not when it rises.
  const [from, to] = zeroForOne
    ? [Math.floor(-last / 256), Math.floor(here / 256)]
    : [Math.floor((here + 1) / 256), Math.floor(last / 256)];
  return Array.from({ length: Math.max(0, to - from + 1) }, (_, i) => from + i);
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

/**
 * Reads every tick that a sale could reach, for all pools at once. A pool with too many of them gets null. With `most`,
 * it reads only that many words of each bitmap, the ones next to the price.
 */
export async function readTicks(
  reader: BlockReader,
  pools: readonly OpenPool[],
  most = Number.POSITIVE_INFINITY,
): Promise<(PoolState | null)[]> {
  const ahead = pools.map((pool) => {
    const words = wordsAhead(pool);
    return { pool, words: pool.zeroForOne ? words.slice(-most) : words.slice(0, most) };
  });
  const flags = (await reader.all(ahead.flatMap(({ pool, words }) => pool.bitmaps(words)))).flat();
  let next = 0;
  const marked = ahead.map(({ pool, words }) => {
    const ticks = words.flatMap((word) => ticksIn(word, flags[next++] as bigint, pool));
    return { pool, ticks: ticks.length > MAX_TICKS ? null : ticks };
  });
  const nets = (await reader.all(marked.flatMap(({ pool, ticks }) => pool.nets(ticks ?? [])))).flat();
  next = 0;
  return marked.map(({ pool: { bitmaps: _, nets: __, ...pool }, ticks }) =>
    ticks === null ? null : { ...pool, ticks: ticks.map((tick) => ({ tick, net: nets[next++] as bigint })) },
  );
}
