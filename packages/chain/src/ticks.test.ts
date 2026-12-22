import { type Address, MAX_TICK, MAX_TICKS, MIN_TICK, type PoolState, sell, sqrtPriceAtTick } from "@kireal/engine";
import { parseAbi } from "viem";
import { describe, expect, it } from "vitest";
import { random } from "../../../engine/vectors/random.mjs";
import { ask, BlockReader, mapped } from "./multicall.ts";
import { inSteps } from "./steps.ts";
import { contract, FakeChain, randomMarket, stateOf } from "./testing.ts";
import { look, type OpenPool, readTicks, ticksIn, wordsAhead } from "./ticks.ts";

const abi = parseAbi([
  "function word(int24 n) view returns (uint256)",
  "function net(int24 tick) view returns (int128)",
]);
const place = `0x${"ab".repeat(20)}` as Address;

/** A pool with these initialized ticks. The liquidity that each one adds is its own number, unless `nets` has another. */
function pool(
  ticks: readonly number[],
  at: Partial<PoolState> & { tick: number; spacing: number; zeroForOne: boolean },
  nets: ReadonlyMap<number, bigint> = new Map(),
) {
  const words = new Map<number, bigint>();
  for (const tick of ticks) {
    const index = tick / at.spacing;
    const word = Math.floor(index / 256);
    words.set(word, (words.get(word) ?? 0n) | (1n << BigInt(index - word * 256)));
  }
  const asked: number[] = [];
  const fake = new FakeChain();
  const word = (n: number) => {
    asked.push(n);
    return words.get(n) ?? 0n;
  };
  const net = (tick: number) => nets.get(tick) ?? BigInt(tick);
  fake.contracts.set(place, contract(abi, { word: word as never, net: net as never }));
  const open: OpenPool = {
    kind: "v3",
    id: place,
    sqrtPrice: 1n << 96n,
    liquidity: 1n,
    fee: 3_000n,
    ...at,
    bitmaps: (all) => all.map((n) => mapped(ask(place, abi, "word", [n]), (flags) => [flags])),
    nets: (all) => all.map((tick) => mapped(ask(place, abi, "net", [tick]), (net) => [net])),
  };
  return { open, asked, reader: new BlockReader(fake.client, 1n) };
}

describe("reading ticks", () => {
  it("finds exactly the ticks that a sale can cross, in both directions", async () => {
    for (const spacing of [1, 7, 60, 200, 32_767]) {
      const last = Math.floor(MAX_TICK / spacing) * spacing;
      const places = [-last, -256 * spacing, -spacing, 0, spacing, 255 * spacing, 256 * spacing, last];
      const ticks = [...new Set(places.filter((tick) => Math.abs(tick) <= last))].sort((a, b) => a - b);
      // On a tick, one below it, one above it, and at both ends.
      const prices = [...ticks.flatMap((tick) => [tick - 1, tick, tick + 1]), 13, -13].filter(
        (tick) => Math.abs(tick) <= MAX_TICK,
      );
      for (const tick of prices) {
        for (const zeroForOne of [true, false]) {
          const { open, reader } = pool(ticks, { tick, spacing, zeroForOne });
          const [found] = await readTicks(reader, [open]);
          const wanted = ticks.filter((t) => (zeroForOne ? t <= tick : t > tick));
          expect(found?.ticks, `price at ${tick}, spacing ${spacing}, ${zeroForOne}`).toEqual(
            wanted.map((t) => ({ tick: t, net: BigInt(t) })),
          );
        }
      }
    }
  }, 60_000);

  it("reads no word behind the price", async () => {
    const down = pool([], { tick: -1, spacing: 60, zeroForOne: true });
    await readTicks(down.reader, [down.open]);
    expect([Math.min(...down.asked), Math.max(...down.asked)]).toEqual([-58, -1]);
    const up = pool([], { tick: -1, spacing: 60, zeroForOne: false });
    await readTicks(up.reader, [up.open]);
    expect([Math.min(...up.asked), Math.max(...up.asked)]).toEqual([0, 57]);
    // From the very last tick there is nothing left to cross upwards.
    expect(wordsAhead({ tick: MAX_TICK, spacing: 1, zeroForOne: false })).toEqual([3465]);
    expect(ticksIn(3465, (1n << 256n) - 1n, { tick: MAX_TICK, spacing: 1, zeroForOne: false })).toHaveLength(23);
  });

  it("keeps several pools apart, and gives up only the one with too many ticks", async () => {
    const at = { tick: 0, spacing: 1, zeroForOne: false };
    const crowded = pool(
      Array.from({ length: MAX_TICKS + 1 }, (_, i) => i + 1),
      at,
    );
    const full = pool(
      Array.from({ length: MAX_TICKS }, (_, i) => i + 1),
      at,
    );
    const few = pool([5, 900], at);
    // Each has its own contract, so they're read one after another here. Together they share requests.
    const results = await Promise.all([crowded, full, few].map(({ reader, open }) => readTicks(reader, [open])));
    expect(results.map(([found]) => found?.ticks.length ?? null)).toEqual([null, MAX_TICKS, 2]);
    const twice = await readTicks(few.reader, [few.open, { ...few.open, tick: 5 }, few.open]);
    expect(twice.map((found) => found?.ticks.map((t) => t.tick))).toEqual([[5, 900], [900], [5, 900]]);
  });
});

describe("a first look at a pool", () => {
  it("sees everything up to the price where it ends, and nothing wrong", async () => {
    let [partly, complete, sold] = [0, 0, 0];
    for (let seed = 1; seed <= 250; seed++) {
      const r = random(seed);
      const spacing = r.pick([1, 10, 60, 200]);
      const market = randomMarket(r, spacing, sqrtPriceAtTick(r.int(-600_000, 600_000)) + r.pick([0n, 1n]));
      const zeroForOne = r.chance(0.5);
      const whole = stateOf(market, { kind: "v3", id: place, zeroForOne, fee: 3_000n });
      const nets = new Map(whole.ticks.map(({ tick, net }) => [tick, net]));
      const { open, asked, reader } = pool([...nets.keys()], whole, nets);
      const most = r.pick([1, 2, 5, 40, 700, 4_000]);
      const [seen] = await look(reader, [open], most);
      if (!seen) throw new Error("There can't be too many ticks");
      expect(asked.length, `seed ${seed}`).toBeLessThanOrEqual(most);
      const { state, end } = seen;
      // These are the ticks that come first in a sale. None is missing before the end.
      const missing = whole.ticks.filter(({ tick }) => !state.ticks.some((found) => found.tick === tick));
      expect([...state.ticks, ...missing].sort((a, b) => a.tick - b.tick)).toEqual(whole.ticks);
      if (end === null) {
        complete++;
        expect(state).toEqual(whole);
        continue;
      }
      partly++;
      expect(state).toEqual({ ...whole, ticks: state.ticks });
      expect(zeroForOne ? end <= whole.sqrtPrice : end >= whole.sqrtPrice).toBe(true);
      for (const { tick } of missing) {
        expect(zeroForOne ? sqrtPriceAtTick(tick) < end : sqrtPriceAtTick(tick) > end, `seed ${seed}`).toBe(true);
      }
      // So a sale that stops there gets the same, and never more than one that may go on.
      for (const amount of [1n, r.sized(60), r.sized(120)]) {
        const sale = sell(state, amount, end);
        const { used, out } = sell(whole, amount, end);
        expect({ used: sale.used, out: sale.out }).toEqual({ used, out });
        expect(sale.out).toBeLessThanOrEqual(sell(whole, amount).out);
        if (sale.out > 0n) sold++;
      }
    }
    expect(Math.min(partly, complete, sold)).toBeGreaterThan(20);
  });

  it("is complete if it has reached the last tick, and otherwise not", async () => {
    for (const zeroForOne of [true, false]) {
      const tick = zeroForOne ? MIN_TICK + 700 : MAX_TICK - 700;
      const { open, reader } = pool([], { tick, spacing: 1, zeroForOne, sqrtPrice: sqrtPriceAtTick(tick) });
      const ends = [];
      for (const most of [1, 2, 3, 4, 5]) ends.push((await look(reader, [open], most))[0]?.end);
      // The last tick is in the third word, counted from the one with the price.
      const edges = [1, 2].map((n) => {
        const word = Math.floor(tick / 256) + (zeroForOne ? 1 - n : n - 1);
        return sqrtPriceAtTick(zeroForOne ? word * 256 : word * 256 + 255);
      });
      expect(ends).toEqual([...edges, null, null, null]);
    }
  });

  it("reads the ticks next to the price when there are more than it may read", async () => {
    const ticks = Array.from({ length: 101 }, (_, i) => i - 50);
    const at = { tick: 10, spacing: 1, sqrtPrice: sqrtPriceAtTick(10) };
    const down = pool(ticks, { ...at, zeroForOne: true });
    const [falling] = await look(down.reader, [down.open], 3);
    expect(falling?.state.ticks.map(({ tick }) => tick)).toEqual([8, 9, 10]);
    expect(falling?.end).toBe(sqrtPriceAtTick(8));
    const up = pool(ticks, { ...at, zeroForOne: false });
    const [rising] = await look(up.reader, [up.open], 3);
    expect(rising?.state.ticks.map(({ tick }) => tick)).toEqual([11, 12, 13]);
    expect(rising?.end).toBe(sqrtPriceAtTick(13));
  });
});

describe("inSteps", () => {
  it("lets other work go on in between, and keeps the order", async () => {
    let turns = 0;
    const timer = setInterval(() => turns++, 1);
    const wait = (n: number) => {
      const until = performance.now() + 5;
      while (performance.now() < until);
      return n * 2;
    };
    const numbers = Array.from({ length: 40 }, (_, i) => i);
    expect(await inSteps(numbers, wait)).toEqual(numbers.map((n) => n * 2));
    clearInterval(timer);
    // It takes 200 ms, and somebody else gets a turn about every 20 ms.
    expect(turns).toBeGreaterThanOrEqual(4);
    expect(await inSteps([], wait)).toEqual([]);
  });
});
