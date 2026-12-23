import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEAD, MAINNET, type SnapshotMeta, v2FactoryAbi, v2PairAbi, v4PoolId } from "@kireal/chain";
import { contract, nodeError } from "@kireal/chain/testing";
import {
  type Address,
  computeReport,
  type HookedPool,
  type PoolState,
  parseResult,
  parseSnapshot,
  SIZES,
  type Snapshot,
  sqrtPriceAtTick,
  writeSnapshot,
} from "@kireal/engine";
import { locksAbi } from "@kireal/engine/abi";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import environments from "../../../deployments/environments.json" with { type: "json" };
import { report, reportText } from "./report.ts";
import { call, TOKEN, V3_POOL, V4_POOL, World } from "./testing.ts";

let world: World;
beforeEach(async () => {
  world = await new World().start();
});
afterEach(() => world.stop());

const place = () => join(mkdtempSync(join(tmpdir(), "kireal-")), "token.snapshot");
/** What the whole of the test token is worth. */
const ANSWER =
  "If all 999,500 TEST that can be sold went to the pools now, sellers would get 19,606.9 ETH. That's 1.96% of its 999,500 ETH face value.";
const { uniswap } = MAINNET;

describe("report", () => {
  it("reads a token from nothing but a node, and prints what it's worth", async () => {
    const file = place();
    const { code, out, err } = await call("report", TOKEN, "--rpc", world.rpc, "--out", file);
    const bytes = new Uint8Array(readFileSync(file));
    const { hash } = computeReport(bytes);
    expect(out).toBe(`${ANSWER}

Token         TEST, ${TOKEN}
Block         20000, 2027-01-15 08:00:00 UTC
Supply        1M TEST
Not counted   500 TEST
Can be sold   999,500 TEST
Face value    999,500 ETH
Pools         2

Sale         Tokens     Exit value   Of face value
0.1%     999.5 TEST     950.34 ETH           95.0%
0.5%   4,997.5 TEST   3,992.79 ETH           79.8%
  1%     9,995 TEST   6,656.66 ETH           66.5%
  5%    49,975 TEST   14,276.5 ETH           28.5%
 10%    99,950 TEST   16,660.4 ETH           16.6%
 25%   249,875 TEST   18,515.4 ETH           7.40%
 50%   499,750 TEST   19,229.1 ETH           3.84%
100%   999,500 TEST   19,606.9 ETH           1.96%

Report hash
${hash}
`);
    expect(err).toBe(`Looking for Uniswap v4 pools\nReading the pools at block 20000\nThe snapshot is in ${file}\n`);
    expect(code).toBe(0);
    expect(await call("recompute", file)).toEqual({ code: 0, out: `${hash}\n`, err: "" });
    expect(parseSnapshot(bytes)).toMatchObject({
      chainId: 4663n,
      block: 20_000n,
      excluded: [{ reason: "pool" }, { reason: "pool" }],
      pools: [
        { kind: "v3", id: V3_POOL },
        { kind: "v4", id: V4_POOL.id },
      ],
    });
  });

  it("searches the whole chain, and then what was added in the meantime", async () => {
    world.growth = 5n;
    const other = { ...V4_POOL, fee: 100, tickSpacing: 1 };
    world.created.push({ block: 20_003n, pool: { ...other, id: v4PoolId(other) } });
    const { out } = await call("report", TOKEN, "--rpc", world.rpc);
    expect(world.searched).toEqual([
      { from: 9_070n, to: 19_069n },
      { from: 19_070n, to: 20_000n },
      { from: 9_070n, to: 20_000n },
      { from: 20_001n, to: 20_015n },
      { from: 20_001n, to: 20_015n },
    ]);
    expect(out).toContain("Block         20015,");
    expect(out).toContain("Pools         3");
  });

  it("takes older v4 pools from a published report if it's told where they are", async () => {
    const lie = { ...V4_POOL, tickSpacing: 60 };
    const known = { blockHash: "0x", blockNumber: "19990", v4Pools: [V4_POOL, lie] };
    world.published.set(`/v1/tokens/${TOKEN}`, { reports: { ETH: known, USDG: null } });
    const quick = await call("report", TOKEN, "--rpc", world.rpc, "--api", `${world.api}/`);
    expect(quick.out).toContain("Pools         2");
    expect(world.searched).toEqual([
      { from: 19_991n, to: 20_000n },
      { from: 19_991n, to: 20_000n },
    ]);
    // Without one, the whole chain has to be searched after all.
    world.published.clear();
    const slow = await call("report", TOKEN, "--rpc", world.rpc, "--api", world.api);
    expect(slow.out).toBe(quick.out);
  });

  it("leaves out what is burned or locked", async () => {
    world.balances.set(DEAD, 10n ** 23n);
    const times = { start: 0n, cliff: 0n, duration: 2n * world.fake.timestamp };
    world.fake.contracts.set(
      environments.production.locks as Address,
      contract(locksAbi, {
        lockCount: () => 1n,
        lockedOf: () => 2n * 10n ** 23n,
        getLock: () => ({
          ...{ token: TOKEN, creator: DEAD, beneficiary: DEAD, transferable: false, ...times },
          ...{ total: 2n * 10n ** 23n, released: 0n },
        }),
      }),
    );
    world.balances.set(environments.production.locks as Address, 2n * 10n ** 23n);
    // Half of the lock has vested.
    expect((await call("report", TOKEN, "--rpc", world.rpc)).out).toContain("Not counted   200,500 TEST");
  });

  it("knows other chains from an API", async () => {
    world.chainId = 46_630;
    const ask = (...more: string[]) => call("report", TOKEN, "--rpc", world.rpc, ...more);
    const unknown = await ask();
    expect([unknown.code, unknown.out]).toEqual([64, ""]);
    expect(unknown.err).toContain("This node is on chain 46630.");
    const config = { chainId: 1, uniswap, contracts: environments.production };
    world.published.set("/v1/config", config);
    expect((await ask("--api", world.api)).err).toContain(`${world.api} is about chain 1, not about chain 46630`);
    world.published.set("/v1/config", { ...config, chainId: 46_630 });
    expect((await ask("--api", world.api)).code).toBe(0);
  });

  it("says why there's no report", async () => {
    const ask = (token: string, ...more: string[]) => call("report", token, "--rpc", world.rpc, ...more);
    expect(await ask(`0x${"99".repeat(20)}`)).toMatchObject({
      code: 1,
      out: "",
      err: expect.stringMatching(/There's no token at this address\.\n$/),
    });
    expect(await ask(TOKEN, "--quote", "usdg")).toMatchObject({
      code: 1,
      err: expect.stringMatching(/There's no Uniswap v3 or v4 pool that buys this token for USDG, .+\n$/),
    });
    world.balances.set(DEAD, world.supply - 500n * 10n ** 18n);
    expect(await ask(TOKEN)).toMatchObject({ code: 4, err: expect.stringContaining("Every token is burned, locked") });
  });

  it("doesn't call it no pool if hooks refuse to sell", async () => {
    const reasonWith = async (...fees: number[]) => {
      world.created = fees.map((fee) => {
        // This hook runs before every swap, and nobody gets anything from the fake chain.
        const hooks = `0x${"80".padStart(40, "0")}` as Address;
        const pool = { currency0: TOKEN, currency1: uniswap.usdg as Address, fee, tickSpacing: 10, hooks };
        return { block: 9_500n, pool: { ...pool, id: v4PoolId(pool) } };
      });
      const { code, err } = await call("report", TOKEN, "--rpc", world.rpc, "--quote", "USDG");
      return [code, err.trimEnd().split("\n").at(-1)];
    };
    expect(await reasonWith(500)).toEqual([
      1,
      "The one pool that buys this token for USDG has a hook that refused every sale.",
    ]);
    expect(await reasonWith(500, 3000)).toEqual([
      1,
      "The 2 pools that buy this token for USDG have hooks that refused every sale.",
    ]);
  });

  it("mentions a v2 pair, because reports don't cover it", async () => {
    const pair = `0x${"22".repeat(20)}` as Address;
    world.fake.contracts.set(uniswap.v2Factory as Address, contract(v2FactoryAbi, { getPair: () => pair }));
    world.fake.contracts.set(pair, contract(v2PairAbi, { getReserves: () => [5n, 7n, 0] }));
    const ask = (quote: string) => call("report", TOKEN, "--rpc", world.rpc, "--quote", quote);
    expect((await ask("ETH")).out).toContain(
      `This token also has a Uniswap v2 pair, ${pair}. Reports cover v3 and v4 pools only.\n`,
    );
    expect((await ask("USDG")).err).toMatch(
      new RegExp(`nothing to measure\\.\nThe token has a Uniswap v2 pair, ${pair}\\. .+ only\\.\n$`),
    );
  });

  it("says what is wrong with a node", async () => {
    world.fake.before = (method) => {
      if (method === "eth_call") throw nodeError(-32_000, "daily request count exceeded");
    };
    expect(await call("report", TOKEN, "--rpc", world.rpc)).toMatchObject({
      code: 69,
      err: expect.stringContaining("This node takes no more requests for now."),
    });
    expect(await call("report", TOKEN, "--rpc", "http://127.0.0.1:9")).toEqual({
      code: 69,
      out: "",
      err: "There's no answer from a node at this address.\n",
    });
    expect((await call("report", TOKEN, "--rpc", world.api)).code).toBe(69);
  });

  it("gives up on a node that doesn't list events", async () => {
    world.searched = null;
    const io = { out: () => {}, err: () => {} };
    await expect(report([TOKEN, "--rpc", world.rpc], io, 300)).rejects.toMatchObject({
      exitCode: 69,
      message: expect.stringContaining("doesn't list the chain's events"),
    });
  });

  it("explains wrong usage before it asks anybody", async () => {
    const wrong = async (...argv: string[]) => {
      const { code, err } = await call("report", ...argv);
      return [code, err.split("\n")[0]];
    };
    expect(await wrong()).toEqual([64, "report needs the address of one token"]);
    expect(await wrong("0x12", "--rpc", world.rpc)).toEqual([64, "report needs the address of one token"]);
    expect(await wrong(TOKEN)).toEqual([64, "report needs a node: --rpc <url>"]);
    expect(await wrong(TOKEN, "--rpc")).toEqual([64, "Unknown or incomplete option --rpc"]);
    expect(await wrong(TOKEN, "--rpc", world.rpc, "--quote", "DAI")).toEqual([64, "--quote is ETH or USDG"]);
    expect((await wrong(TOKEN, "--rpc", world.rpc, "--out", join(place(), "x"))).join()).toMatch(/^1,ENOENT/);
    expect([world.fake.requests, world.searched]).toEqual([[], []]);
  });
});

// The website reads this file when it's built, and its sentences don't need it.
vi.mock("../../../apps/web/lib/site.ts", () => ({ site: {} }));

describe("the answer in words", () => {
  const ONE = 10n ** 18n;
  const price = sqrtPriceAtTick(0);
  const base = { id: `0x${"33".repeat(20)}`, zeroForOne: true, sqrtPrice: price, tick: 0 } as const;
  const wide: PoolState = { ...base, kind: "v3", liquidity: 100n * ONE, fee: 3000n, spacing: 60, ticks: [] };
  /** Nobody buys below its only tick. */
  const small: PoolState = { ...wide, ticks: [{ tick: -600, net: 100n * ONE }] };
  /** A pool whose hook has a say. The quoter answers for sizes up to `bps`, and pays one ETH for so many tokens. */
  const hooked = (bps: number, tokens = 2n): HookedPool => ({
    id: `0x${"44".repeat(32)}`,
    zeroForOne: true,
    sqrtPrice: price,
    quotes: new Map(
      SIZES.filter((size) => size <= bps).map((size) => [size, (1_000n * ONE * BigInt(size)) / 10_000n / tokens]),
    ),
  });
  const snapshot = (pools: readonly PoolState[], others: readonly HookedPool[] = []): Snapshot => ({
    chainId: 4663n,
    block: 20_000n,
    timestamp: 1_800_000_000n,
    token: { address: TOKEN, decimals: 18 },
    quote: { address: DEAD, decimals: 18 },
    supply: 1_000n * ONE,
    excluded: [],
    pools,
    hooked: others,
  });
  const leftOut = (reason: SnapshotMeta["skipped"][number]["reason"], count = 1, listed = count) => ({
    skipped: Array.from({ length: listed }, () => ({ id: `0x${"55".repeat(32)}` as const, reason })),
    skippedCounts: { [reason]: count },
  });
  const nothing = {
    symbol: "TEST",
    name: null,
    v4Pools: [],
    v2: null,
    lockedUntil: null,
    skipped: [],
    skippedCounts: {},
  };

  /** The same report as the API gives it to the website, as far as the sentences need it. */
  const published = (bytes: Uint8Array, { symbol, skipped, skippedCounts }: SnapshotMeta) => {
    const { token, hooked } = parseSnapshot(bytes);
    return {
      token: { symbol, decimals: token.decimals },
      quote: { asset: "ETH" },
      sizes: parseResult(computeReport(bytes).result).sizes.map(({ bps, amount, sold, out, faceValue, best }) => ({
        bps,
        amount: `${amount}`,
        faceValue: `${faceValue}`,
        engine: { sold: `${sold}`, out: `${out}`, legs: [] },
        best: { source: best.source, pool: best.index, out: `${best.out}` },
      })),
      hookedPools: hooked,
      skippedPools: skipped,
      skippedCount: Object.values(skippedCounts).reduce((sum, count) => sum + count, 0),
    };
  };

  const DRY = /The pools run dry after [\d.]+ TEST\. The rest couldn't be sold at any price\.$/;
  const OPEN = /The pools that Kireal can compute run dry after [\d.]+ TEST\. Others might take some of the rest\.$/;
  it.each<[string, RegExp, Snapshot, Partial<SnapshotMeta>?]>([
    ["everything can be sold", /^If all 1,000 TEST .+ That's 9\.\d+% of its 1,000 ETH face value\.$/, snapshot([wide])],
    ["the token has no name for itself", /^If all 1,000 tokens that can be sold/, snapshot([wide]), { symbol: null }],
    ["the pools are too small", DRY, snapshot([small])],
    ["the other pools are empty", DRY, snapshot([small]), leftOut("NO_LIQUIDITY", 3)],
    ["a pool beyond the limit wasn't computed", OPEN, snapshot([small]), leftOut("BEYOND_LIMIT")],
    ["a pool with too many ticks wasn't computed", OPEN, snapshot([small]), leftOut("TOO_MANY_TICKS")],
    ["the list of other pools was cut", OPEN, snapshot([small]), leftOut("NO_LIQUIDITY", 101, 100)],
    ["a pool with a hook would pay less", OPEN, snapshot([small], [hooked(10_000, 1_000n)])],
    ["a pool with a hook would pay more", /500 ETH\. That's 50\.0% of [^.]+\.$/, snapshot([small], [hooked(10_000)])],
    ["a hook refuses large sales", /^The largest sale .+ is 25% of .+ for 125 ETH\.$/, snapshot([], [hooked(2_500)])],
    ["a hook refuses every sale", /^No pool would quote a sale of this token\.$/, snapshot([], [hooked(0)])],
  ])("is the website's if %s", async (_, words, content, changes = {}) => {
    const site = "../../../apps/web/lib/report.ts";
    const { answerText } = (await import(site)) as { answerText: (report: unknown) => string };
    const bytes = writeSnapshot(content);
    const meta: SnapshotMeta = { ...nothing, ...changes };
    const [answer] = reportText(bytes, meta, "ETH").split("\n");
    expect(answer).toMatch(words);
    expect(answer).toBe(answerText(published(bytes, meta)));
  });
});
