import { expect, it } from "vitest";
import { type Random, random } from "../../../engine/vectors/random.mjs";
import { MAX_SQRT_PRICE, MIN_SQRT_PRICE, type PoolState, sell, sqrtPriceAtTick } from "../src/index.ts";
import { core, fromJsbi, sdk, sellWithSdk, toJsbi } from "./sdk.ts";

const TIERS = [
  [100, 1],
  [500, 10],
  [3000, 60],
  [10000, 200],
] as const;
const token = (n: number) => new core.Token(1, `0x${n.toString(16).padStart(40, "0")}`, 18, `T${n}`);
const T0 = token(1);
const T1 = token(2);
type SdkPool = InstanceType<typeof sdk.Pool>;

interface World {
  ticks: { tick: number; net: bigint; gross: bigint }[];
  fee: number;
  spacing: number;
}

/** A pool made of random positions, so that its ticks are always consistent. */
function world(r: Random): World {
  const [fee, spacing] = r.pick(TIERS);
  const edge = Math.floor(887272 / spacing);
  const net = new Map<number, bigint>();
  const gross = new Map<number, bigint>();
  for (let n = r.int(1, 8); n > 0; n--) {
    const center = r.int(-Math.min(edge, 3000), Math.min(edge, 3000));
    const half = r.pick([1, 5, 60, 700, edge]);
    const low = Math.max(-edge, center - r.int(1, half)) * spacing;
    const high = Math.min(edge, center + r.int(1, half)) * spacing;
    const liquidity = r.sized(100, 30);
    net.set(low, (net.get(low) ?? 0n) + liquidity);
    net.set(high, (net.get(high) ?? 0n) - liquidity);
    for (const t of [low, high]) gross.set(t, (gross.get(t) ?? 0n) + liquidity);
  }
  const ticks = [...net].map(([tick, change]) => ({ tick, net: change, gross: gross.get(tick) ?? 0n }));
  return { ticks: ticks.sort((x, y) => x.tick - y.tick), fee, spacing };
}
const liquidityAt = (w: World, tick: number) =>
  w.ticks.filter((t) => t.tick <= tick).reduce((sum, t) => sum + t.net, 0n);
const theirs = (w: World, price: bigint, tick: number): SdkPool =>
  new sdk.Pool(
    T0,
    T1,
    w.fee,
    toJsbi(price),
    toJsbi(liquidityAt(w, tick)),
    tick,
    w.ticks.map((t) => new sdk.Tick({ index: t.tick, liquidityGross: toJsbi(t.gross), liquidityNet: toJsbi(t.net) })),
  );
const mine = (w: World, zeroForOne: boolean, price: bigint, tick: number): PoolState => ({
  kind: "v3",
  id: `0x${"11".repeat(20)}`,
  zeroForOne,
  sqrtPrice: price,
  tick,
  liquidity: liquidityAt(w, tick),
  fee: BigInt(w.fee),
  spacing: w.spacing,
  ticks: w.ticks.filter((t) => (zeroForOne ? t.tick <= tick : t.tick > tick)),
});

/** One eighth of 3,000 pools: a first sale, one more from where it ended, one from a tick, and one up to a price. */
export function compareSales(part: number): void {
  it(`matches the Uniswap SDK's swaps, part ${part} of 8`, { timeout: 400_000 }, async () => {
    const totals = { first: 0, drained: 0, next: 0, atTick: 0, limited: 0 };
    const check = async (
      seed: number,
      what: string,
      sdkPool: SdkPool,
      pool: PoolState,
      amount: bigint,
      limit?: bigint,
    ) => {
      const input = core.CurrencyAmount.fromRawAmount(pool.zeroForOne ? T0 : T1, toJsbi(amount));
      const [output, after] = await sdkPool.getOutputAmount(input, limit === undefined ? limit : toJsbi(limit));
      const sale = sell(pool, amount, limit);
      const { sqrtPrice, liquidity, tick } = sale.state;
      const a = `${sale.out} ${sqrtPrice} ${liquidity} ${tick}`;
      const b = `${fromJsbi(output.quotient)} ${fromJsbi(after.sqrtRatioX96)} ${fromJsbi(after.liquidity)} ${after.tickCurrent}`;
      if (a !== b) expect.fail(`${what} differs for seed ${seed}:\n${a}\n${b}`);
      if (limit === undefined) {
        // This is how snapshot.ts asks the SDK, with the ticks of a snapshot instead of a complete pool.
        const end = await sellWithSdk(pool, amount);
        const c = `${end.out} ${end.sqrtPrice} ${end.liquidity} ${end.tick}`;
        if (c !== b) expect.fail(`${what} differs with the ticks of a snapshot, for seed ${seed}:\n${c}\n${b}`);
      }
      return { sale, after };
    };
    for (let seed = part; seed <= 3_000; seed += 8) {
      const r = random(seed + 5_000_000);
      const w = world(r);
      const first = w.ticks[0]?.tick ?? 0;
      const last = w.ticks.at(-1)?.tick ?? 0;
      const tick = Math.max(-887271, Math.min(887270, r.int(first - 5 * w.spacing, last + 5 * w.spacing)));
      const low = sqrtPriceAtTick(tick);
      const price = low + 1n + r.below(sqrtPriceAtTick(tick + 1) - low - 1n);
      const pool = mine(w, r.chance(0.5), price, tick);
      const amount = r.sized(r.pick([60, 100, 140, 180]), 1);
      const { sale, after } = await check(seed, "The first sale", theirs(w, price, tick), pool, amount);
      totals.first++;
      if (sale.used < amount) {
        totals.drained++;
        // Asking for exactly what the pool took gives the same answer. The check against the chain relies on this.
        const again = sell(pool, sale.used);
        if (again.out !== sale.out || again.used !== sale.used) expect.fail(`Selling again differs for seed ${seed}`);
      } else {
        await check(seed, "The next sale", after, sale.state, r.sized(120, 1));
        totals.next++;
      }
      // Up to the price of a tick, or up to any other one that a sale can reach.
      const down = pool.zeroForOne;
      const end = down ? MIN_SQRT_PRICE + 1n : MAX_SQRT_PRICE - 1n;
      const way = down ? price - end : end - price;
      const near = r.below(way < 1n << 90n ? way : 1n << 90n) + 1n;
      const prices = w.ticks.map((t) => sqrtPriceAtTick(t.tick));
      const ahead = prices.filter((p) => (down ? p < price && p >= end : p > price && p <= end));
      const limit = r.pick([down ? price - near : price + near, ...ahead]);
      const limited = await check(seed, "The sale up to a price", theirs(w, price, tick), pool, amount, limit);
      if (limited.sale.used < amount && limited.sale.state.sqrtPrice === limit) totals.limited++;
      // A swap that ends exactly on a tick leaves the price on it. A falling price counts as the tick below.
      const at = r.pick(w.ticks).tick;
      if (at > -887271 && at < 887271) {
        const below = r.chance(0.5);
        const current = below ? at - 1 : at;
        const start = mine(w, r.chance(below ? 0.8 : 0.5), sqrtPriceAtTick(at), current);
        await check(seed, "The sale from a tick", theirs(w, sqrtPriceAtTick(at), current), start, amount);
        totals.atTick++;
      }
    }
    console.log(`part ${part}: ${JSON.stringify(totals)}`);
    expect(totals.first).toBe(375);
    expect(totals.drained).toBeGreaterThan(20);
    expect(totals.next).toBeGreaterThan(20);
    expect(totals.atTick).toBeGreaterThan(300);
    expect(totals.limited).toBeGreaterThan(100);
  });
}
