import {
  type Address,
  computeReport,
  type Hex,
  KirealError,
  parseResult,
  parseSnapshot,
  type ReportData,
  type Snapshot,
  sqrtPriceAtTick,
} from "@kireal/engine";
import { decodeFunctionData, HttpRequestError, ResponseBodyTooLargeError, TimeoutError } from "viem";
import { describe, expect, it } from "vitest";
import { v3QuoterAbi, v4QuoterAbi } from "./abis.ts";
import { buildSnapshot } from "./build.ts";
import { checkAgainstQuoter } from "./check.ts";
import { ETH, MAINNET, type QuoteAsset } from "./config.ts";
import { RequestBudget } from "./multicall.ts";
import type { V4Pool } from "./pools-v4.ts";
import { FakeUniswap, hookRefusal, type Market, nodeError } from "./testing.ts";

const { weth, usdg: maybeUsdg, v3Quoter, v4Quoter } = MAINNET.uniswap;
const usdg = maybeUsdg as Address;
/** Above WETH and below USDG. */
const TOKEN = `0x${"5e".repeat(20)}` as Address;
const TICK = 138_000;
const SUPPLY = 10n ** 27n;
const MAX_INT128 = 2n ** 127n - 1n;

/** A market where buyers wait from the current price up to `reach` ticks further on, for a token that is currency1. */
function market(liquidity: bigint, { spacing = 60, tick = TICK, reach = 40_000 } = {}): Market {
  const at = (n: number) => Math.floor(n / spacing) * spacing;
  return {
    spacing,
    sqrtPrice: sqrtPriceAtTick(tick) + 1_000n,
    positions: [{ lower: at(tick), upper: at(tick + reach), liquidity }],
  };
}
/** The amounts that the quoters were asked about, in order. */
function questionsTo(world: FakeUniswap) {
  const asked: { quoter: "v3" | "v4"; amount: bigint; block: bigint | undefined }[] = [];
  world.chain.before = (_, questions) => {
    const block = world.chain.requests.at(-1)?.block;
    for (const { to, data } of questions) {
      if (to === v3Quoter) {
        const { functionName, args } = decodeFunctionData({ abi: v3QuoterAbi, data });
        if (functionName === "quoteExactInputSingle") asked.push({ quoter: "v3", block, amount: args[0].amountIn });
      } else if (to === v4Quoter) {
        const { functionName, args } = decodeFunctionData({ abi: v4QuoterAbi, data });
        if (functionName === "quoteExactInputSingle") asked.push({ quoter: "v4", block, amount: args[0].exactAmount });
      }
    }
  };
  return asked;
}
/** A token with one report, and what the check of that report needs. */
async function setup(
  fill: (world: FakeUniswap, v4: V4Pool[]) => void,
  { supply = SUPPLY, quote = "ETH" as QuoteAsset } = {},
) {
  const world = new FakeUniswap();
  const v4Pools: V4Pool[] = [];
  world.addToken(TOKEN, { supply });
  fill(world, v4Pools);
  const request = { token: TOKEN, quote, block: 900n, config: MAINNET, v4Pools, locks: null };
  const { bytes, meta } = await buildSnapshot(world.chain.client, request);
  const [snapshot, data] = [parseSnapshot(bytes), parseResult(computeReport(bytes).result)];
  world.chain.requests.length = 0;
  const options = { contracts: MAINNET.uniswap, v4Pools: meta.v4Pools };
  const check = (
    change: { v4Pools?: V4Pool[]; budget?: RequestBudget } = {},
    report = data,
    from: Snapshot = snapshot,
  ) => checkAgainstQuoter(world.chain.client, from, report, { ...options, ...change });
  return { world, snapshot, data, check, asked: questionsTo(world) };
}
const v4Of = (world: FakeUniswap, state: Market, fee = 3000, other: Address = ETH, protocol = 0) =>
  world.addV4({ currency0: other, currency1: TOKEN, fee, hooks: ETH }, state, { protocol });
const legsOf = ({ sizes }: ReportData) => sizes.flatMap(({ bps, legs }) => legs.map((leg) => ({ bps, ...leg })));

/** Four pools of different kinds and prices, all deep enough for the whole supply. */
const four = (world: FakeUniswap, v4: V4Pool[]) => {
  world.addV3(TOKEN, weth, 3000, market(3n * 10n ** 24n));
  world.addV3(TOKEN, weth, 500, market(10n ** 24n, { spacing: 10, tick: TICK - 90 }));
  v4.push(v4Of(world, market(2n * 10n ** 24n, { tick: TICK + 30 }), 3000, ETH, (700 << 12) | 300));
  v4.push(v4Of(world, market(2n * 10n ** 24n, { spacing: 200 }), 10_000, weth));
};

describe("the check of a report", () => {
  it("matches when Uniswap's quoters give the same numbers, at the block of the report", async () => {
    const { data, check, asked } = await setup(four);
    const { status, legs } = await check();
    expect(status).toBe("match");
    expect(legs).toEqual(
      legsOf(data).map(({ bps, pool, out }) => ({ bps, pool, result: "match", quoted: out, reason: null })),
    );
    // Every pool took part, and every size.
    expect(new Set(legs.map(({ pool }) => pool)).size).toBe(4);
    expect(new Set(legs.map(({ bps }) => bps)).size).toBe(8);
    expect(asked).toHaveLength(legs.length);
    expect(new Set(asked.map(({ block }) => block))).toEqual(new Set([900n]));
  });

  it("matches in the other direction too, when the token is sold for USDG", async () => {
    const { snapshot, check } = await setup(
      (world, v4) => {
        // Here the token is currency0, so its price falls.
        const falling = (spacing: number): Market => ({
          spacing,
          sqrtPrice: sqrtPriceAtTick(-300_000),
          positions: [{ lower: -400_200, upper: 400_200, liquidity: 10n ** 22n }],
        });
        world.addV3(TOKEN, usdg, 3000, falling(60));
        v4.push(
          world.addV4({ currency0: TOKEN, currency1: usdg, fee: 500, hooks: ETH }, falling(200), { protocol: 1000 }),
        );
      },
      { quote: "USDG" },
    );
    expect(snapshot.pools.map(({ zeroForOne, fee }) => [zeroForOne, fee])).toEqual([
      [true, 3000n],
      [true, 1500n],
    ]);
    expect(await check()).toMatchObject({ status: "match" });
  });

  it("fails for a single unit of difference in a single pool", async () => {
    for (const change of [1n, -1n]) {
      const { world, snapshot, data, check } = await setup(four);
      const pool = snapshot.pools[2]?.id as Hex;
      const largest = legsOf(data)
        .filter((leg) => leg.pool === 2)
        .at(-1);
      world.quotes.set(pool, (amount, usual) => usual() + (amount === largest?.sold ? change : 0n));
      const { status, legs } = await check();
      expect(status).toBe("differs");
      expect(legs.filter(({ result }) => result !== "match")).toEqual([
        { bps: 10_000, pool: 2, result: "differs", quoted: (largest?.out ?? 0n) + change, reason: null },
      ]);
    }
  });

  it("fails when a quoter refuses a sale that the engine has priced, and says why", async () => {
    const { world, snapshot, check } = await setup(four);
    world.quotes.set(snapshot.pools[3]?.id as Hex, () => {
      throw hookRefusal(ETH, "0xdeadbeef");
    });
    const { status, legs } = await check();
    expect(status).toBe("differs");
    expect(legs.filter(({ pool }) => pool === 3).map(({ result, quoted, reason }) => [result, quoted, reason])).toEqual(
      legs.filter(({ pool }) => pool === 3).map(() => ["differs", null, "0xdeadbeef"]),
    );
    expect(legs.filter(({ pool }) => pool !== 3).every(({ result }) => result === "match")).toBe(true);
  });

  it("asks for what was sold, because the v4 quoter refuses what a pool can't take", async () => {
    // Both pools run dry long before everything is sold.
    const { data, check, asked } = await setup((world, v4) => {
      world.addV3(TOKEN, weth, 3000, market(10n ** 21n));
      v4.push(v4Of(world, market(10n ** 21n)));
    });
    const legs = legsOf(data);
    const dry = data.sizes.filter(({ amount, sold }) => sold < amount);
    expect(dry.length).toBeGreaterThan(2);
    expect(await check()).toMatchObject({ status: "match" });
    // At all sizes beyond that they sell the same amount, which is asked once.
    const wanted = new Set(legs.map(({ pool, sold }) => `${pool === 0 ? "v3" : "v4"} ${sold}`));
    expect(asked.map(({ quoter, amount }) => `${quoter} ${amount}`).sort()).toEqual([...wanted].sort());
    expect(wanted.size).toBe(legs.length - 2 * (dry.length - 1));
  });

  it("asks about two pools that sell the same amount, once about each", async () => {
    const { check, asked, data } = await setup((world, v4) => {
      for (const fee of [3000, 3001]) v4.push(v4Of(world, market(10n ** 24n), fee));
      for (const pool of v4) world.quotes.set(pool.id, (_, usual) => usual() + (pool.fee === 3001 ? 1n : 0n));
    });
    const { legs } = await check();
    expect(asked).toHaveLength(legsOf(data).length);
    // The answer for one of them isn't taken for the other one.
    expect(new Set(legs.map(({ pool, result }) => `${pool} ${result}`)).size).toBe(2);
  });

  it("is only partial when one sale takes more gas than a call may use", async () => {
    // The largest sale crosses almost 2,000 ticks in one pool. The other pool has only one tick.
    const { check, snapshot } = await setup((world, v4) => {
      const positions = Array.from({ length: 2_000 }, (_, i) => ({
        lower: TICK + 10 * i,
        upper: TICK + 10 * i + 10,
        liquidity: 6n * 10n ** 23n + BigInt(i),
      }));
      v4.push(v4Of(world, { spacing: 10, sqrtPrice: sqrtPriceAtTick(TICK), positions }));
      world.addV3(TOKEN, weth, 3000, market(10n ** 21n));
    });
    const { status, legs } = await check();
    expect(status).toBe("partial");
    const kinds = legs.map(({ pool, result, quoted, reason }) => [
      snapshot.pools[pool]?.kind,
      result,
      quoted === null,
      reason,
    ]);
    expect(kinds).toContainEqual(["v4", "match", false, null]);
    expect(kinds).toContainEqual(["v4", "unavailable", true, "more gas than a call may use"]);
    expect(
      legs.filter(({ pool }) => snapshot.pools[pool]?.kind === "v3").every(({ result }) => result === "match"),
    ).toBe(true);
  });

  it("has no answer when the node is in trouble, and the report stays as it is", async () => {
    const url = "http://node";
    for (const trouble of [
      nodeError(-32000, "missing trie node 12ab (path )"),
      nodeError(-32000, "header not found"),
      nodeError(-32000, "daily request count exceeded"),
      new HttpRequestError({ url, status: 502 }),
      new TimeoutError({ url, body: {} }),
      new ResponseBodyTooLargeError({ maxSize: 5, size: 6 }),
    ]) {
      const { world, data, check } = await setup(four);
      world.chain.before = () => {
        throw trouble;
      };
      const { status, legs } = await check();
      expect(status).toBe("unavailable");
      const nothing = { result: "unavailable", quoted: null, reason: "no answer from the node" };
      expect(legs).toEqual(legsOf(data).map(({ bps, pool }) => ({ bps, pool, ...nothing })));
    }
  });

  it("doesn't ask the v4 quoter about an amount that it can't take", async () => {
    // The pool takes the whole supply. Only the sale of all of it can be too large, and only by one unit.
    for (const [supply, questions] of [
      [MAX_INT128, 8],
      [MAX_INT128 + 1n, 7],
    ] as const) {
      const { data, check, asked } = await setup((world, v4) => void v4.push(v4Of(world, market(10n ** 36n))), {
        supply,
      });
      const { status, legs } = await check();
      expect(legsOf(data).at(-1)?.sold).toBe(supply);
      expect(asked).toHaveLength(questions);
      expect(status).toBe(questions === 8 ? "match" : "partial");
      expect(legs.slice(0, questions).map(({ result }) => result)).toEqual(Array(questions).fill("match"));
      const large = { bps: 10_000, pool: 0, result: "unavailable", quoted: null, reason: "too large for the quoter" };
      expect(legs.slice(questions)).toEqual(questions === 8 ? [] : [large]);
    }
  });

  it("lets a v3 sale of any size through", async () => {
    const { check, asked } = await setup((world) => void world.addV3(TOKEN, weth, 3000, market(10n ** 37n)), {
      supply: 1n << 130n,
    });
    expect(await check()).toMatchObject({ status: "match" });
    expect(asked.at(-1)?.amount).toBe(1n << 130n);
  });

  it("never takes a mistake of its own for trouble with the node", async () => {
    const { world, check } = await setup(four);
    // An answer that nobody can read, from a contract that isn't Uniswap's multicall.
    world.chain.client.call = async () => ({ data: "0x1234" });
    await expect(check()).rejects.toThrow();
  });

  it("also asks about pools that take the tokens and pay nothing", async () => {
    // A price like any other, and so little behind it that not even one unit comes out.
    const dust = (world: FakeUniswap, v4: V4Pool[]) => {
      world.addV3(TOKEN, weth, 3000, market(3n));
      v4.push(v4Of(world, market(2n, { reach: 600 })));
    };
    const { world, snapshot, data, check, asked } = await setup(dust);
    expect(data.face).toBeGreaterThan(10n ** 20n);
    expect(legsOf(data)).toEqual([]);
    const { status, legs } = await check();
    expect(status).toBe("match");
    const pays = { result: "match", quoted: 0n, reason: null };
    expect(legs).toEqual(data.sizes.flatMap(({ bps }) => [0, 1].map((pool) => ({ bps, pool, ...pays }))));
    // Both run dry at once, so there is one question about each.
    expect(asked).toHaveLength(2);

    world.quotes.set(snapshot.pools[1]?.id as Hex, () => 1n);
    const other = await check();
    expect(other.status).toBe("differs");
    expect(other.legs[1]).toEqual({ bps: 10, pool: 1, result: "differs", quoted: 1n, reason: null });
    // A report without sales belongs only to a snapshot in which nothing pays.
    const rich = { ...snapshot, pools: snapshot.pools.map((pool) => ({ ...pool, liquidity: 10n ** 24n })) };
    await expect(check({}, undefined, rich)).rejects.toThrow(/pool 0 pays for it$/);
  });

  it("isn't needed when the engine priced nothing, because every quote is already Uniswap's own", async () => {
    const { world, data, check } = await setup((world, v4) => {
      const hooks = `0x${"c0".repeat(18)}0080` as const;
      v4.push(world.addV4({ currency0: ETH, currency1: TOKEN, fee: 3000, hooks }, market(10n ** 24n)));
    });
    expect(data.sizes.map(({ best }) => best.source)).toEqual(Array(8).fill("hook"));
    expect(await check()).toEqual({ status: "quoted", legs: [] });
    expect(world.chain.requests).toEqual([]);
  });

  it("stops at the limits of the report, which isn't trouble with the node", async () => {
    const { check } = await setup(four);
    const codeOf = (budget: RequestBudget) =>
      check({ budget }).then(
        ({ status }) => status,
        (error) => (error instanceof KirealError ? error.code : String(error)),
      );
    expect(await codeOf(new RequestBudget(400))).toBe("match");
    expect(await codeOf(new RequestBudget(0))).toBe("TOO_MANY_CALLS");
    expect(await codeOf(new RequestBudget(400, Date.now() - 1))).toBe("REPORT_TIMEOUT");
  });

  it("refuses a report that doesn't belong to its snapshot", async () => {
    const { snapshot, check, world } = await setup(four);
    await expect(check({ v4Pools: [] })).rejects.toThrow(/Nobody gave the key of pool 0x\w{64}$/);
    await expect(check({}, undefined, { ...snapshot, pools: snapshot.pools.slice(0, 3) })).rejects.toThrow(
      /names pool 3/,
    );
    expect(world.chain.requests).toEqual([]);
  });
});
