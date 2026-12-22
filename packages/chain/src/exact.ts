import { MAX_POOLS, type PoolState, sell } from "@kireal/engine";
import { largest, type Skip } from "./choose.ts";
import type { BlockReader } from "./multicall.ts";
import { type Look, look, type OpenPool, readTicks } from "./ticks.ts";

/** How many words of tick bitmaps, and how many ticks, a first look reads over all pools. */
const FIRST_LOOK = 40_000;
/** After a first look, so many pools are read in full. */
const MAX_FULL = 16;

/**
 * The pools that the engine computes. If there are more than a report may have, those stay that pay the most for the
 * whole supply (docs/04 section 2).
 *
 * Anybody can open a pool for any token, so there can be thousands, and reading them all isn't possible. A first look
 * reads the ticks next to the price of each one. It only counts what a sale gets there, so nobody can push out the
 * others with liquidity that merely seems to go on.
 */
export async function deepestExact(
  reader: BlockReader,
  open: readonly OpenPool[],
  sellable: bigint,
  skip: Skip,
): Promise<PoolState[]> {
  const most = open.length > MAX_POOLS ? Math.ceil(FIRST_LOOK / open.length) : Number.POSITIVE_INFINITY;
  const seen = usable(open, await look(reader, open, most), skip);
  const near = await largest(seen, ({ state, end }) => sell(state, sellable, end ?? undefined).out, MAX_FULL, skip);
  const partly = near.filter(({ end }) => end !== null).map(({ pool }) => pool);
  const rest = (await readTicks(reader, partly)).map((state) => state && { state, end: null });
  const full = [...near.filter(({ end }) => end === null), ...usable(partly, rest, skip)].map(({ state }) => state);
  return largest(full, (pool) => sell(pool, sellable).out, MAX_POOLS, skip);
}

/** Leaves out the pools that have too many ticks, and those that have nothing at all. */
function usable(pools: readonly OpenPool[], looks: readonly (Look | null)[], skip: Skip) {
  return pools.flatMap((pool, i) => {
    const seen = looks[i];
    if (!seen) {
      skip(pool.id, "TOO_MANY_TICKS");
      return [];
    }
    const { state, end } = seen;
    const empty = state.liquidity === 0n && state.ticks.length === 0;
    // A price at the very end of a range still has the liquidity of that range, but no buyer.
    if (end === null && (empty || sell(state, 1n).used === 0n)) {
      skip(pool.id, "NO_LIQUIDITY");
      return [];
    }
    return [{ id: pool.id, pool, state, end }];
  });
}
