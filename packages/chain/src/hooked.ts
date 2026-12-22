import { BPS, type Hex, type HookedPool, MAX_POOLS, mulDiv, SIZES } from "@kireal/engine";
import { largest, type Skip } from "./choose.ts";
import type { UniswapContracts } from "./config.ts";
import type { BlockReader } from "./multicall.ts";
import type { V4Pool } from "./pools-v4.ts";
import { MAX_V4_AMOUNT, type Trial, trySales } from "./trials.ts";

export interface OpenHookedPool {
  readonly id: Hex;
  readonly key: V4Pool;
  readonly zeroForOne: boolean;
}
/** A sale of one of the sizes in a report, or of a smaller part, which has no `bps`. */
interface Size {
  readonly bps: number | null;
  readonly amount: bigint;
}
interface PaidSale extends Size {
  readonly out: bigint;
}

/** So many pools are tried at every size. If there are more, a look at a few sizes in all of them decides. */
const MAX_TRIED = 16;
const LOOK_SIZES = [10, 100, 500, 2500, 10000];
/** So many pools get that look, in so many requests. Nobody can push one out by opening others later. */
const MAX_LOOKED_AT = 600;
const LOOK_REQUESTS = 60;
/** Sales that are too small to move the price: a millionth of everything that can be sold, and a bit more. */
const SMALL_PARTS = [1_000_000n, 100_000n, 10_000n];

/**
 * The pools whose hook takes part in swaps, with what Uniswap's quoter says they pay. A quote only counts if a trial
 * sale at the same block really gets that much (docs/04 section 2). If there are too many pools, those with the
 * largest quotes stay. `open` has the oldest pool first.
 */
export async function deepestHooked(
  reader: BlockReader,
  contracts: UniswapContracts,
  open: readonly OpenHookedPool[],
  sellable: bigint,
  skip: Skip,
): Promise<HookedPool[]> {
  const sizesOf = (all: readonly number[]) =>
    all.map((bps): Size => ({ bps, amount: mulDiv(sellable, BigInt(bps), BPS) }));
  /** The pools that take at least one of these sales and pay something for it. */
  const paying = async (pools: readonly OpenHookedPool[], all: readonly Size[], most?: number) => {
    const sizes = all.filter(({ amount }) => amount > 0n);
    // Uniswap refuses larger amounts, whatever the hook does.
    const possible = sizes.filter(({ amount }) => amount <= MAX_V4_AMOUNT);
    const sales = pools.map(({ key, zeroForOne }) => possible.map(({ amount }) => ({ pool: key, zeroForOne, amount })));
    const trials = await trySales(reader, contracts, sales, most);
    return pools.flatMap((pool, i) => {
      const own = trials[i] as Trial[];
      const paid = sizes.flatMap((size, n): PaidSale[] => {
        const out = own[n];
        return typeof out === "bigint" ? [{ ...size, out }] : [];
      });
      const best = largestQuote(paid);
      if (best > 0n) return [{ ...pool, paid, best }];
      const refused = own.includes("refused") || possible.length < sizes.length;
      skip(pool.id, refused ? "REFUSED" : own.includes("untried") ? "BEYOND_LIMIT" : "NO_LIQUIDITY");
      return [];
    });
  };

  let near = open;
  if (open.length > MAX_TRIED) {
    for (const { id } of open.slice(MAX_LOOKED_AT)) skip(id, "BEYOND_LIMIT");
    const seen = await paying(open.slice(0, MAX_LOOKED_AT), sizesOf(LOOK_SIZES), LOOK_REQUESTS);
    near = await largest(seen, ({ best }) => best, MAX_TRIED, skip);
  }
  const small = SMALL_PARTS.map((part) => ({ bps: null, amount: sellable / part }));
  const pools = await paying(near, [...small, ...sizesOf(SIZES)]);
  return (await largest(pools, ({ best }) => best, MAX_POOLS, skip)).map(({ id, zeroForOne, paid }) => ({
    id,
    zeroForOne,
    sqrtPrice: bestPrice(paid, zeroForOne),
    quotes: new Map(paid.flatMap(({ bps, out }) => (bps === null ? [] : [[bps, out] as const]))),
  }));
}

const largestQuote = (paid: readonly PaidSale[]) =>
  paid.reduce((most, { bps, out }) => (bps !== null && out > most ? out : most), 0n);

/**
 * The best price that one of these sales got, in Uniswap's form. The price that the pool itself names says nothing if
 * its hook sets another one.
 */
function bestPrice(paid: readonly PaidSale[], zeroForOne: boolean): bigint {
  const { amount, out } = paid.reduce((a, b) => (b.out * a.amount > a.out * b.amount ? b : a));
  // Rounded so that what was sold isn't worth less than what it got.
  return zeroForOne ? root(((out << 192n) - 1n) / amount) + 1n : root((amount << 192n) / out);
}

/** The square root, rounded down. */
export function root(value: bigint): bigint {
  if (value < 2n) return value;
  // Newton's method comes down to it from anywhere above.
  let guess = 1n << BigInt(Math.ceil(value.toString(2).length / 2));
  for (;;) {
    const next = (guess + value / guess) >> 1n;
    if (next >= guess) return guess;
    guess = next;
  }
}
