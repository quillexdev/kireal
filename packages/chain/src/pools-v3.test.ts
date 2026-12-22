import { type Address, MAX_TICK, sqrtPriceAtTick } from "@kireal/engine";
import { getAddress } from "viem";
import { describe, expect, it } from "vitest";
import { random } from "../../../engine/vectors/random.mjs";
import { v3FactoryAbi } from "./abis.ts";
import { ETH, MAINNET, type UniswapContracts } from "./config.ts";
import { BlockReader } from "./multicall.ts";
import { findV3Pools, openV3Pools } from "./pools-v3.ts";
import { contract, FakeUniswap, type Market, randomMarket } from "./testing.ts";
import { readTicks } from "./ticks.ts";

const { weth, usdg: maybeUsdg, v3Factory } = MAINNET.uniswap;
const usdg = maybeUsdg as Address;
/** One address below those of WETH and USDG, and one above them. */
const LOW = `0x${"01".repeat(20)}` as Address;
const HIGH = `0x${"fe".repeat(20)}` as Address;
const PRICE_ONE = 1n << 96n;

const readerOf = (world: FakeUniswap) => new BlockReader(world.chain.client, world.chain.block);
const find = (world: FakeUniswap, token: Address) => findV3Pools(readerOf(world), world.contracts, token);
const empty = (spacing: number): Market => ({ spacing, sqrtPrice: PRICE_ONE, positions: [] });

describe("v3 pools", () => {
  it("are found for WETH and USDG, whatever side the token is on", async () => {
    for (const token of [LOW, HIGH]) {
      const world = new FakeUniswap();
      const pools = [
        { quote: "ETH", quoteToken: weth, fee: 3000, spacing: 60 },
        { quote: "ETH", quoteToken: weth, fee: 10000, spacing: 200 },
        { quote: "USDG", quoteToken: usdg, fee: 100, spacing: 1 },
      ] as const;
      const known = pools.map((pool) => ({
        ...pool,
        address: world.addV3(token, pool.quoteToken, pool.fee, empty(pool.spacing)),
      }));
      // Pools that this token has nothing to do with, and one for something that Kireal doesn't report.
      world.addV3(token, token === LOW ? HIGH : LOW, 3000, empty(60));
      world.addV3(weth, usdg, 500, empty(10));
      expect(await find(world, token)).toEqual(known);
    }
  });

  it("are found for WETH and USDG themselves, each against the other one", async () => {
    const world = new FakeUniswap();
    const address = world.addV3(weth, usdg, 500, empty(10));
    const pool = { address, fee: 500, spacing: 10 };
    expect(await find(world, weth)).toEqual([{ ...pool, quote: "USDG", quoteToken: usdg }]);
    expect(await find(world, usdg)).toEqual([{ ...pool, quote: "ETH", quoteToken: weth }]);
  });

  it("are found where USDG doesn't exist, and nobody asks for the zero address there", async () => {
    const contracts: UniswapContracts = { ...MAINNET.uniswap, usdg: null };
    const world = new FakeUniswap(contracts);
    const address = world.addV3(LOW, weth, 3000, empty(60));
    const pairs = new Set<string>();
    const answer = world.chain.contracts.get(v3Factory);
    world.chain.contracts.set(v3Factory, (data) => {
      if (data.startsWith("0x1698ee82")) pairs.add(`0x${data.slice(98, 138)}`);
      return answer?.(data) ?? "0x";
    });
    expect((await find(world, LOW)).map((pool) => pool.address)).toEqual([address]);
    expect([...pairs]).toEqual([weth]);
  });

  it("are found at every fee that any factory has, with the spacing that this factory gave it", async () => {
    // The list stands here a second time on purpose: a fee that the code forgets hides all pools that have it.
    const fees = [100, 200, 300, 400, 500, 2500, 3000, 10000, 20000];
    const world = new FakeUniswap();
    const wanted = fees.map((fee, i) => ({ fee, spacing: 3 * i + 2 }));
    for (const { fee, spacing } of wanted) world.addV3(LOW, weth, fee, empty(spacing));
    const found = await find(world, LOW);
    expect(found.map(({ fee, spacing }) => ({ fee, spacing }))).toEqual(wanted);
    // A factory may answer with the letters of an address in any case.
    world.chain.contracts.set(
      v3Factory,
      contract(v3FactoryAbi, { feeAmountTickSpacing: () => 60, getPool: () => getAddress(weth) }),
    );
    expect(new Set((await find(world, LOW)).map(({ address }) => address))).toEqual(new Set([weth]));
  });

  it("are read right in any state, in both directions", async () => {
    const r = random(3);
    for (const token of [LOW, HIGH]) {
      for (let round = 0; round < 12; round++) {
        const world = new FakeUniswap();
        for (const [fee, spacing] of [
          [100, 1],
          [500, 10],
          [3000, 60],
          [10000, 200],
        ] as const) {
          const tick = r.pick([r.int(-MAX_TICK + 1, MAX_TICK - 1), r.int(-300, 300)]);
          const sqrtPrice = sqrtPriceAtTick(tick) + r.pick([0n, -1n, r.below(1_000n)]);
          world.addV3(token, r.pick([weth, usdg]), fee, randomMarket(r, spacing, sqrtPrice));
        }
        const pools = await find(world, token);
        expect(pools).toHaveLength(4);
        const states = await readTicks(readerOf(world), await openV3Pools(readerOf(world), token, pools));
        expect(states).toEqual(pools.map(({ address }) => world.state(address, token === LOW)));
      }
    }
  });

  it("have no price before somebody opens them", async () => {
    const world = new FakeUniswap();
    world.addV3(LOW, weth, 3000, { spacing: 60, sqrtPrice: 0n, positions: [] });
    const pools = await find(world, LOW);
    const [pool] = await openV3Pools(readerOf(world), LOW, pools);
    expect(pool).toMatchObject({ sqrtPrice: 0n, liquidity: 0n });
    expect(await openV3Pools(readerOf(world), LOW, [])).toEqual([]);
    expect(await find(world, ETH)).toEqual([]);
  });
});
