import { expect, it } from "vitest";
import { random, randomSnapshot } from "../../../engine/vectors/random.mjs";
import { sell as plainly } from "../../../engine/vectors/reference.mjs";
import {
  encodeAscii,
  KirealError,
  MAX_TICK,
  MIN_TICK,
  type PoolState,
  parseSnapshot,
  sell,
  sqrtPriceAtTick,
} from "./index.ts";

const EVERYTHING = 1n << 200n;

/** What a sale gives and where the pool is then, or why it's refused. */
function answerOf(work: () => { used: bigint; out: bigint; state: PoolState }) {
  try {
    const { used, out, state } = work();
    return { found: [used, out, state.sqrtPrice, state.tick, state.liquidity], state };
  } catch (error) {
    if (error instanceof Error && "code" in error) return { found: error.code, state: null };
    throw error;
  }
}
/** The pools of a random file. No engine accepts some of these files. */
function poolsOf(seed: number): readonly PoolState[] {
  try {
    return parseSnapshot(encodeAscii(randomSnapshot(seed))).pools;
  } catch (error) {
    if (error instanceof KirealError) return [];
    throw error;
  }
}
/** What it takes to get from the start to the ends of the next price ranges, also of those without a tick there. */
function endsOf(pool: PoolState): bigint[] {
  const { zeroForOne, spacing, tick } = pool;
  const word = 256 * spacing;
  const edges = [0, 1, 2].map((n) =>
    zeroForOne ? (Math.floor(tick / word) - n) * word : (Math.floor(tick / word) + n + 1) * word - spacing,
  );
  const near = zeroForOne ? pool.ticks.slice(-5) : pool.ticks.slice(0, 5);
  return [...edges, ...near.map((row) => row.tick)]
    .filter((at) => at > MIN_TICK && at < MAX_TICK && (zeroForOne ? at <= tick : at > tick))
    .flatMap((at) => {
      const { found } = answerOf(() => sell(pool, EVERYTHING, sqrtPriceAtTick(at)));
      return Array.isArray(found) ? [found[0] as bigint] : [];
    });
}

it("gives the same as going through every price range again, whatever was sold before", () => {
  const seen = { sales: 0, refused: 0, atAnEnd: 0 };
  for (let seed = 1; seed <= 700; seed++) {
    const r = random(seed);
    for (const pool of poolsOf(seed)) {
      const states = [pool];
      const ends = endsOf(pool);
      const amounts = [1n, EVERYTHING, ...ends];
      for (let i = 0; i < 12; i++) {
        const from = states[r.int(0, states.length - 1)] as PoolState;
        // A mistake would show in sales that end where a price range ends, or next to it.
        const near = (amounts[r.int(0, amounts.length - 1)] as bigint) + BigInt(r.int(-1, 1));
        const amount = r.chance(0.3) || near < 0n ? r.sized(120) : near;
        const { found, state } = answerOf(() => sell(from, amount));
        expect(found, `seed ${seed}, sale ${i} of ${amount}`).toEqual(answerOf(() => plainly(from, amount)).found);
        seen.sales++;
        if (state) states.push(state);
        else seen.refused++;
        if (from === pool && ends.includes(amount)) seen.atAnEnd++;
      }
    }
  }
  expect(seen.sales).toBeGreaterThan(10_000);
  expect(seen.refused).toBeGreaterThan(10);
  expect(seen.atAnEnd).toBeGreaterThan(300);
});

it("goes through a price range only once", () => {
  // Every tick is initialized, so this pool has 20,000 ranges.
  const ticks = Array.from({ length: 20_000 }, (_, i) => ({ tick: i - 20_000, net: i % 2 === 0 ? 5n : -5n }));
  const pool: PoolState = {
    kind: "v3",
    id: "0x01",
    zeroForOne: true,
    sqrtPrice: sqrtPriceAtTick(1),
    tick: 1,
    liquidity: 10n ** 24n,
    fee: 3000n,
    spacing: 1,
    ticks,
  };
  const seconds = (work: () => unknown) => {
    const start = performance.now();
    work();
    return (performance.now() - start) / 1_000;
  };
  const once = seconds(() => sell(pool, EVERYTHING));
  const often = seconds(() => {
    for (let i = 0; i < 100; i++) sell(pool, EVERYTHING - BigInt(i));
  });
  expect(often).toBeLessThan(once);
});
