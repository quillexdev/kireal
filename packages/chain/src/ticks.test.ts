import { type Address, MAX_TICK, MAX_TICKS } from "@kireal/engine";
import { parseAbi } from "viem";
import { describe, expect, it } from "vitest";
import { ask, BlockReader, mapped } from "./multicall.ts";
import { contract, FakeChain } from "./testing.ts";
import { type OpenPool, readTicks, ticksIn, wordsAhead } from "./ticks.ts";

const abi = parseAbi([
  "function word(int24 n) view returns (uint256)",
  "function net(int24 tick) view returns (int128)",
]);
const place = `0x${"ab".repeat(20)}` as Address;

/** A pool with these initialized ticks. The liquidity that each one adds is its own number. */
function pool(ticks: readonly number[], at: { tick: number; spacing: number; zeroForOne: boolean }) {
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
  fake.contracts.set(place, contract(abi, { word: word as never, net: ((tick: number) => BigInt(tick)) as never }));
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
