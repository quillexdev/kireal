import {
  type Address,
  type Hex,
  MAX_SQRT_PRICE,
  MAX_TICK,
  MIN_SQRT_PRICE,
  type PoolState,
  sqrtPriceAtTick,
  tickAtSqrtPrice,
} from "@kireal/engine";
import { encodeFunctionResult, hexToBigInt } from "viem";
import { describe, expect, it } from "vitest";
import { random } from "../../../engine/vectors/random.mjs";
import { poolStorageAbi } from "./abis.ts";
import { ETH, MAINNET } from "./config.ts";
import { LogReader } from "./logs.ts";
import { BlockReader } from "./multicall.ts";
import { findV4Pools, newV4Pools, openV4Pools, swapFee, type V4Pool, v4PoolId } from "./pools-v4.ts";
import { DYNAMIC_FEE, FakeUniswap, type Market, randomMarket } from "./testing.ts";
import { type OpenPool, readTicks } from "./ticks.ts";

const { weth, usdg: maybeUsdg, poolManager } = MAINNET.uniswap;
const usdg = maybeUsdg as Address;
const TOKEN = `0x${"5e".repeat(20)}` as Address;
const PRICE_ONE = 1n << 96n;

const readerOf = (world: FakeUniswap) => new BlockReader(world.chain.client, world.chain.block);
const open = (world: FakeUniswap, token: Address, pools: readonly V4Pool[]) =>
  openV4Pools(readerOf(world), poolManager, token, pools);
/** Everything that a snapshot says about a pool. */
async function read(world: FakeUniswap, token: Address, pools: readonly V4Pool[]): Promise<(PoolState | null)[]> {
  const found = await readTicks(readerOf(world), await open(world, token, pools));
  return found.map((pool) => {
    if (!pool) return null;
    const { key: _, ...state } = pool as PoolState & { key: V4Pool };
    return state;
  });
}
const numbersOf = ({ sqrtPrice, tick, liquidity, fee }: OpenPool) => [sqrtPrice, tick, liquidity, fee];

describe("the storage of PoolManager", () => {
  it("has a pool where `cast index` finds it", () => {
    // The first v4 pool on Robinhood Chain. The fake storage, which the other tests rely on, has to agree with that.
    const world = new FakeUniswap();
    const other = "0x42bcdf8d4116545d04dd5b76f48b614450f18b1b";
    const market: Market = {
      spacing: 60,
      sqrtPrice: PRICE_ONE,
      positions: [
        { lower: -887_220, upper: 60, liquidity: 1_000n },
        { lower: 60, upper: 887_220, liquidity: 400n },
      ],
    };
    const { id } = world.addV4({ currency0: weth, currency1: other, fee: 3000, hooks: ETH }, market);
    expect(id).toBe("0xdb2c20421239d46bb30a7a73029b7f9b7f166489bfb972057d33cbd7249413a5");
    const half = (slot: Hex, upper: boolean) => {
      const value = hexToBigInt(world.storage.get(slot) ?? "0x0");
      return upper ? BigInt.asIntN(128, value >> 128n) : BigInt.asUintN(128, value);
    };
    const pool = "0xb39d2cb61dc88920a90239f7dd543ad5c2a3e3c39215e65c7b882c43014e68bc";
    expect(BigInt.asUintN(160, hexToBigInt(world.storage.get(pool) ?? "0x0"))).toBe(PRICE_ONE);
    expect(half("0xb39d2cb61dc88920a90239f7dd543ad5c2a3e3c39215e65c7b882c43014e68bf", false)).toBe(1_000n);
    const first = "0x61a151ee3ced4dd90533afffa00226772d65d0b9e9c62c16b4c5145cd94666f8";
    expect([half(first, true), half(first, false)]).toEqual([1_000n, 1_000n]);
    const middle = "0xb73fcd7159a84ee5b19baa1f156ba4b801cbe147ff07e13cd48ee02d21194126";
    expect([half(middle, true), half(middle, false)]).toEqual([-600n, 1_400n]);
    // Tick -887,220 is number -14,787, so it's bit 61 of word -58. Tick 887,220 is bit 195 of word 57.
    const words = [
      ["0xafabc5fb84fd25ea6f6ac8943682f0d6f15a5ae78b6532f4ec809425cd50f6cb", 61n],
      ["0x252fb8627d3086f7f0742e95e4e4a0265db594b608eb820281c20514c1907d5d", 195n],
    ] as const;
    for (const [slot, bit] of words) expect(hexToBigInt(world.storage.get(slot) ?? "0x0")).toBe(1n << bit);
  });

  it("is read right for any pool, in both directions", async () => {
    const r = random(4);
    const world = new FakeUniswap();
    const pools: V4Pool[] = [];
    for (let i = 0; i < 150; i++) {
      const spacing = r.pick([1, 10, 60, 200, 32_767]);
      const usable = MAX_TICK - 1;
      const tick = r.pick([r.int(-usable, usable), r.int(-300, 300)]);
      // On a tick, right below one, and somewhere between two.
      const sqrtPrice = sqrtPriceAtTick(tick) + r.pick([0n, -1n, r.below(1_000n)]);
      const [low, high] = [r.hex(20), r.hex(20)].sort() as [Address, Address];
      const [currency0, currency1] = i % 2 === 0 ? [low, TOKEN] : [TOKEN, high];
      const fee = r.pick([0, 1, 500, 3000, 999_999, 1_000_000, DYNAMIC_FEE]);
      const protocol = r.pick([0, r.int(0, 1000) * 4096 + r.int(0, 1000)]);
      const lp = fee === DYNAMIC_FEE ? r.int(0, 1_000_000) : fee;
      pools.push(
        world.addV4({ currency0, currency1, fee, hooks: r.hex(20) }, randomMarket(r, spacing, sqrtPrice), {
          protocol,
          lp,
        }),
      );
    }
    const found = await read(world, TOKEN, pools);
    expect(found).toEqual(pools.map(({ id, currency0 }) => world.state(id, currency0 === TOKEN)));
    // The same pools again, for somebody who sells the other currency of each one.
    for (const pool of pools.slice(0, 40)) {
      const other = pool.currency0 === TOKEN ? pool.currency1 : pool.currency0;
      expect(await read(world, other, [pool])).toEqual([world.state(pool.id, other === pool.currency0)]);
    }
    // Every kind of pool was there.
    const states = found.flatMap((state) => state ?? []);
    expect(states.some(({ tick, liquidity }) => tick < 0 && liquidity > 0n)).toBe(true);
    expect(states.some(({ ticks }) => ticks.some(({ net }) => net === 0n))).toBe(true);
    expect(states.some(({ sqrtPrice, tick }) => sqrtPriceAtTick(tick) === sqrtPrice)).toBe(true);
  });

  it("keeps the tick that PoolManager wrote, also when the price says another one", async () => {
    // A sale that stops exactly on a tick leaves the pool below it, although the price is still the one of the tick.
    const world = new FakeUniswap();
    const market = {
      spacing: 60,
      sqrtPrice: sqrtPriceAtTick(-120),
      tick: -121,
      positions: [
        { lower: -600, upper: -120, liquidity: 7n },
        { lower: -120, upper: 600, liquidity: 100n },
      ],
    };
    const pool = world.addV4({ currency0: TOKEN, currency1: weth, fee: 500, hooks: ETH }, market);
    const [state] = await read(world, TOKEN, [pool]);
    expect(tickAtSqrtPrice(market.sqrtPrice)).toBe(-120);
    expect(state).toMatchObject({ tick: -121, liquidity: 7n, ticks: [{ tick: -600, net: 7n }] });
  });

  it("has no price for a pool that nobody has opened", async () => {
    const world = new FakeUniswap();
    const key = { currency0: ETH, currency1: TOKEN, fee: 3000, tickSpacing: 60, hooks: ETH };
    const [pool] = await open(world, TOKEN, [{ ...key, id: v4PoolId(key) }]);
    expect(pool && numbersOf(pool)).toEqual([0n, 0, 0n, 0n]);
    expect(await open(world, TOKEN, [])).toEqual([]);
  });

  it("has the lowest and the highest price that a pool can have", async () => {
    const world = new FakeUniswap();
    const key = { currency0: ETH, currency1: TOKEN, hooks: ETH };
    const prices = [MIN_SQRT_PRICE, MAX_SQRT_PRICE - 1n];
    const pools = prices.map((sqrtPrice, i) =>
      world.addV4({ ...key, fee: i }, { spacing: 1, sqrtPrice, positions: [] }),
    );
    expect((await open(world, TOKEN, pools)).map(({ sqrtPrice, tick }) => [sqrtPrice, tick])).toEqual([
      [MIN_SQRT_PRICE, -MAX_TICK],
      [MAX_SQRT_PRICE - 1n, MAX_TICK - 1],
    ]);
  });

  it("comes back in the right order when it takes several requests", async () => {
    const r = random(9);
    const world = new FakeUniswap();
    // Two slots for each pool, and 3,000 slots at most in one question.
    const pools = Array.from({ length: 3_200 }, (_, i) =>
      world.addV4(
        { currency0: ETH, currency1: TOKEN, fee: i, hooks: ETH },
        {
          spacing: 60,
          sqrtPrice: PRICE_ONE + r.sized(90),
          positions: [{ lower: -60, upper: 60_000, liquidity: BigInt(i) }],
        },
      ),
    );
    const found = await open(world, TOKEN, pools);
    expect(found.map(numbersOf)).toEqual(pools.map(({ id }) => numbersOf(world.state(id, false) as never)));
    expect(world.chain.requests.length).toBeGreaterThan(1);

    // A pool with more ticks than fit into one question, next to a small one.
    const positions = Array.from({ length: 4_000 }, (_, i) => ({
      lower: 3 * i - 9_000,
      upper: 3 * i - 8_999,
      liquidity: 1n + r.sized(80),
    }));
    const key = { currency0: TOKEN, currency1: weth, hooks: ETH };
    const large = world.addV4({ ...key, fee: 1 }, { spacing: 1, sqrtPrice: sqrtPriceAtTick(200_000), positions });
    const small = world.addV4(
      { ...key, fee: 2 },
      { spacing: 1, sqrtPrice: PRICE_ONE, positions: positions.slice(0, 9) },
    );
    const states = await read(world, TOKEN, [small, large, small]);
    expect(states).toEqual([small, large, small].map(({ id }) => world.state(id, true)));
    expect(states.map((state) => state?.ticks.length)).toEqual([18, 8_000, 18]);
  });

  it("isn't believed when a slot is missing from the answer", async () => {
    const world = new FakeUniswap();
    const pool = world.addV4(
      { currency0: ETH, currency1: TOKEN, fee: 1, hooks: ETH },
      { spacing: 1, sqrtPrice: PRICE_ONE, positions: [] },
    );
    const result = [`0x${"11".repeat(32)}`] as const;
    const short = encodeFunctionResult({ abi: poolStorageAbi, functionName: "extsload", result });
    world.chain.contracts.set(poolManager, () => short);
    await expect(open(world, TOKEN, [pool])).rejects.toMatchObject({
      code: "UPSTREAM_UNAVAILABLE",
      detail: { contract: poolManager, refused: "0xdbd035ff" },
    });
  });
});

describe("the fee of a v4 swap", () => {
  it("is what Uniswap's ProtocolFeeLibrary gives", () => {
    // The protocol's fee, the fee of the liquidity providers, and the fee of a swap, all in millionths.
    for (const [protocol, lp, whole] of [
      [0n, 3_000n, 3_000n],
      [1_000n, 0n, 1_000n],
      [1_000n, 3_000n, 3_997n],
      [500n, 10_000n, 10_495n],
      // The part that both would take is rounded down, so the fee is rounded up.
      [1n, 1n, 2n],
      [999n, 333n, 1_332n],
      [1_000n, 999n, 1_999n],
      [1_000n, 1_000n, 1_999n],
      [1_000n, 1_000_000n, 1_000_000n],
    ] as const) {
      // Uniswap keeps the fee for selling currency0 in the lower 12 bits, and the other one above it.
      expect(swapFee(protocol, lp, true), `${protocol} and ${lp}`).toBe(whole);
      expect(swapFee(protocol << 12n, lp, false), `${protocol} and ${lp}`).toBe(whole);
      expect(swapFee(protocol, lp, false)).toBe(lp);
      expect(swapFee(protocol << 12n, lp, true)).toBe(lp);
    }
    expect([true, false].map((zeroForOne) => swapFee((250n << 12n) | 1_000n, 3_000n, zeroForOne))).toEqual([
      3_997n,
      3_250n,
    ]);
  });
});

describe("the ID of a v4 pool", () => {
  it("is the hash of all five values", () => {
    const r = random(2);
    const world = new FakeUniswap();
    for (let i = 0; i < 50; i++) {
      const spacing = r.int(1, 32_767);
      const key = {
        currency0: r.pick([ETH, r.hex(20)]),
        currency1: r.hex(20),
        fee: r.pick([r.int(0, 1_000_000), DYNAMIC_FEE]),
        hooks: r.hex(20),
      };
      const { id, ...whole } = world.addV4(key, { spacing, sqrtPrice: 0n, positions: [] });
      expect(v4PoolId(whole)).toBe(id);
    }
  });
});

describe("v4 pools in the log of the chain", () => {
  const OTHER = `0x${"0f".repeat(20)}` as Address;
  const { signal } = new AbortController();
  /** One pool for every pair of these currencies. A decoded log has capital letters in addresses, as in this hook's. */
  function setup(token: Address) {
    const world = new FakeUniswap();
    world.chain.block = 20_000n;
    const currencies = [ETH, weth, usdg, OTHER, token].sort();
    const pools = currencies.flatMap((currency0, i) =>
      currencies.slice(i + 1).map((currency1, j) => {
        const key = { currency0, currency1, fee: 100 * i + j, hooks: `0x${"cd".repeat(20)}` as Address };
        const market = { spacing: 60, sqrtPrice: PRICE_ONE, positions: [] };
        return world.addV4(key, market);
      }),
    );
    const between = (a: Address, b: Address) =>
      pools.filter(({ currency0, currency1 }) => [a, b].includes(currency0) && [a, b].includes(currency1));
    return { world, between };
  }
  const byId = (a: V4Pool, b: V4Pool) => (a.id < b.id ? -1 : 1);

  it("are found if they sell the token for the asset, on either side, and no others are", async () => {
    // Below all of the others except for ETH, between them, and above them.
    for (const token of [`0x${"01".repeat(20)}`, TOKEN, `0x${"fe".repeat(20)}`] as const) {
      const { world, between } = setup(token);
      const reader = new LogReader([], { clients: [world.chain.client] });
      for (const [quote, assets] of [
        ["ETH", [ETH, weth]],
        ["USDG", [usdg]],
      ] as const) {
        const wanted = assets.flatMap((asset) => between(token, asset)).sort(byId);
        expect(wanted).toHaveLength(assets.length);
        expect((await findV4Pools(reader, MAINNET, token, quote, 20_000n, signal)).sort(byId)).toEqual(wanted);
        expect((await newV4Pools(world.chain.client, MAINNET, token, quote, 9_400n, 9_600n)).sort(byId)).toEqual(
          wanted,
        );
      }
    }
  });

  it("are found in exactly the blocks that were asked for", async () => {
    const world = new FakeUniswap();
    world.chain.block = 9_100n;
    const { client } = world.chain;
    const market = { spacing: 60, sqrtPrice: PRICE_ONE, positions: [] };
    // One pool in each block, from the one where PoolManager begins.
    const pools = Array.from({ length: 30 }, (_, i) =>
      world.addV4({ currency0: ETH, currency1: TOKEN, fee: i, hooks: ETH }, market, { opened: 9_070n + BigInt(i) }),
    );
    const reader = new LogReader([], { clients: [client], startRange: 4n });
    expect(await findV4Pools(reader, MAINNET, TOKEN, "ETH", 9_090n, signal)).toEqual(pools.slice(0, 21));
    // The newest ones take a single request, however many there are.
    world.chain.requests.length = 0;
    expect(await newV4Pools(client, MAINNET, TOKEN, "ETH", 9_075n, 9_099n)).toEqual(pools.slice(5));
    expect(world.chain.requests).toHaveLength(1);
  });
});
