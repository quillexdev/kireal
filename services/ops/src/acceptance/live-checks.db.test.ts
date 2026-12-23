import { DEAD, ETH, MAINNET, MULTICALL3, type V4PoolKey } from "@kireal/chain";
import { FakeUniswap, nodeError, Revert } from "@kireal/chain/testing";
import { locks } from "@kireal/db";
import { createTestDatabase, type TestDatabase } from "@kireal/db/testing";
import type { Address } from "@kireal/engine";
import { createPublicClient, custom, RpcRequestError } from "viem";
import { afterEach, beforeEach, describe, expect, inject, it } from "vitest";
import { LOCKS, type TestContext, testContext } from "../jobs/testing.ts";
import { Refused } from "../lib/api.ts";
import type { LiveToken } from "../lib/live-tokens.ts";
import { confirmedParts, judge } from "./live-checks.ts";

describe("what the quoters confirm", () => {
  const size = (check: string | null, ...legs: string[]) => ({
    check,
    engine: { legs: legs.map((check) => ({ check })) },
  });
  const pools = [{}] as never;

  it("is counted for every part of every sale", () => {
    const reports = [
      { pools, sizes: [size("match", "match"), size("unavailable", "match", "unavailable")] },
      { pools, sizes: [size("match", "match", "match", "match")] },
    ];
    expect(confirmedParts(reports)).toEqual({ parts: 6, matched: 5, unproved: 0 });
  });

  it("can't be nothing in a report about pools that the engine computes", () => {
    const reports = [
      { pools, sizes: [size("unavailable", "unavailable"), size("unavailable")] },
      // No pool pays anything here, and the quoter agrees.
      { pools, sizes: [size("match"), size("unavailable", "unavailable")] },
      // Here every pool has a hook, and then there is no engine that could be wrong.
      { pools: [], sizes: [size(null)] },
    ];
    expect(confirmedParts(reports)).toEqual({ parts: 2, matched: 0, unproved: 1 });
  });
});

const TOKEN = `0x${"ab".repeat(20)}` as Address;
const { weth, poolManager } = MAINNET.uniswap;
const E18 = 10n ** 18n;
const NOW = 1_800_000_000n;
const market = {
  spacing: 60,
  sqrtPrice: 2n ** 96n,
  positions: [{ lower: -6_000, upper: 6_000, liquidity: 10n ** 22n }],
};
/** Somebody only offers the token here. Selling it raises the price, and all the liquidity is below. */
const offered = { ...market, positions: [{ lower: -600, upper: -60, liquidity: 10n ** 22n }] };
/** A hook that runs before every swap, and one that only knows when somebody adds liquidity. */
const [IN_SWAPS, ELSEWHERE] = [`0x${"5".repeat(36)}0080`, `0x${"5".repeat(36)}0800`] as [Address, Address];

let database: TestDatabase;
let test: TestContext;
let uniswap: FakeUniswap;
/** What the node answers instead, if there is something. A trial sale is a call to nobody. */
let trouble: ((method: string, to?: Address) => void) | undefined;
beforeEach(async () => {
  database = await createTestDatabase(inject("databaseUrl"));
  test = testContext(database);
  uniswap = new FakeUniswap();
  uniswap.chain.timestamp = NOW;
  trouble = undefined;
});
afterEach(async () => {
  test.close();
  await database.close();
});

/** A node that also answers calls to a single contract, as the quoters get them from here. */
const node = () =>
  createPublicClient({
    transport: custom(
      {
        async request({ method, params }) {
          const { to, data } = (params?.[0] ?? {}) as { to?: Address; data: `0x${string}` };
          trouble?.(method, to);
          const quoter = [MAINNET.uniswap.v3Quoter, MAINNET.uniswap.v4Quoter].find((address) => address === to);
          if (method !== "eth_call" || !quoter) return uniswap.chain.client.request({ method, params } as never);
          try {
            return uniswap.chain.contracts.get(quoter)?.(data);
          } catch (error) {
            if (!(error instanceof Revert)) throw error;
            const reverted = { code: 3, message: "execution reverted", data: error.data };
            throw new RpcRequestError({ body: {}, url: "http://node", error: reverted });
          }
        },
      },
      { retryCount: 0 },
    ),
    cacheTime: 0,
  });
const ask = (pool: LiveToken["pool"], code: string) =>
  judge(
    { ...test.context, client: node() },
    { token: TOKEN, quote: "ETH", pool, isNew: true },
    new Refused(code, "Text.", 200),
  );

const v3Pool = { kind: "v3", tokenIn: TOKEN, tokenOut: weth, fee: 3_000 } as const;
const v4Pool = (hooks: Address, about = market) => {
  const pool = uniswap.addV4({ currency0: ETH, currency1: TOKEN, fee: 3_000, hooks }, about);
  const { id, ...key }: V4PoolKey & { id: `0x${string}` } = pool;
  return { id, pool: { kind: "v4", key, zeroForOne: false } as const };
};

describe("a token of which nothing can be sold", () => {
  const all = { [ETH]: 1n * E18, [DEAD]: 2n * E18, [poolManager]: 3n * E18 };
  const v3 = () => uniswap.addV3(TOKEN, weth, 3_000, market);
  /** One lock of ten tokens, of which so much has vested and been paid out. */
  async function lock(vestedParts: bigint, released: bigint): Promise<void> {
    const terms = { total: 10n * E18, released, start: NOW - vestedParts * 100n, duration: 1_000n };
    uniswap.addLocks(LOCKS, [{ token: TOKEN, ...terms }]);
    const accounts = { token: TOKEN, creator: ETH, beneficiary: ETH, transferable: false };
    const start = Number(terms.start);
    const times = { startAt: start, cliffAt: start, duration: Number(terms.duration) };
    const made = { createdTx: `0x${"1".repeat(64)}`, createdBlock: 1n, createdAt: new Date() } as const;
    await database.db.insert(locks).values({ id: 1n, total: terms.total, released, ...accounts, ...times, ...made });
  }

  it("is burned, in pools, or locked down to the last unit", async () => {
    const balances: Record<Address, bigint> = { ...all, [v3()]: 4n * E18 };
    uniswap.addToken(TOKEN, { supply: 10n * E18, balances });
    expect(await ask(v3Pool, "NOTHING_SELLABLE")).toEqual({ is: "right" });
    balances[DEAD] = 2n * E18 - 1n;
    const wrong = { is: "wrong", why: "NOTHING_SELLABLE, but somebody can sell" };
    expect(await ask(v3Pool, "NOTHING_SELLABLE")).toEqual(wrong);
  });

  it("can be sold as soon as a part of its lock has vested", async () => {
    uniswap.addToken(TOKEN, { supply: 16n * E18, balances: { ...all, [LOCKS]: 10n * E18 } });
    await lock(0n, 0n);
    expect(await ask(v3Pool, "NOTHING_SELLABLE")).toEqual({ is: "right" });
    await database.db.delete(locks);
    await lock(1n, 0n);
    expect(await ask(v3Pool, "NOTHING_SELLABLE")).toMatchObject({ is: "wrong" });
  });

  it("isn't one that doesn't say who has it", async () => {
    uniswap.addToken(TOKEN, { supply: 0n });
    const honest = uniswap.chain.contracts.get(TOKEN);
    uniswap.chain.contracts.set(TOKEN, (data) => {
      if (data.toLowerCase().includes(poolManager.slice(2))) throw new Revert();
      return honest?.(data) ?? "0x";
    });
    const why = "NOTHING_SELLABLE, but the token doesn't say who has how much";
    expect(await ask(v3Pool, "NOTHING_SELLABLE")).toEqual({ is: "wrong", why });
  });
});

describe("a token that nobody buys", () => {
  const buys = { is: "wrong", why: "NO_POOLS, but the quoter would buy some" };
  beforeEach(() => uniswap.addToken(TOKEN, { supply: 10n ** 9n * E18 }));

  it("has nobody in a pool that only offers it", async () => {
    expect(await ask(v4Pool(ETH, offered).pool, "NO_POOLS")).toEqual({ is: "right" });
  });

  it("isn't one that the quoter would buy, in v3 or v4", async () => {
    uniswap.addV3(TOKEN, weth, 3_000, market);
    expect(await ask(v3Pool, "NO_POOLS")).toEqual(buys);
    expect(await ask(v4Pool(ETH).pool, "NO_POOLS")).toEqual(buys);
  });

  it("isn't excused by a hook that has no say in swaps", async () => {
    expect(await ask(v4Pool(ELSEWHERE).pool, "NO_POOLS")).toEqual(buys);
  });

  it("can have a hook that refuses, or whose promise no sale gets", async () => {
    const deep = { ...market, positions: [{ lower: -6_000, upper: 6_000, liquidity: 10n ** 26n }] };
    const { id, pool } = v4Pool(IN_SWAPS, deep);
    const refuse = () => {
      throw new Revert();
    };
    expect(await ask(pool, "NO_POOLS")).toEqual({ is: "wrong", why: "NO_POOLS, but a trial sale got its money" });
    uniswap.pays.set(id, refuse);
    expect(await ask(pool, "NO_POOLS")).toEqual({ is: "right" });
    uniswap.pays.clear();
    uniswap.quotes.set(id, refuse);
    expect(await ask(pool, "NO_POOLS")).toEqual({ is: "right" });
  });
});

it("never accepts another reason, and says so if the node doesn't answer", async () => {
  uniswap.addToken(TOKEN, { supply: E18 });
  expect(await ask(v3Pool, "SOURCES_DISAGREE")).toEqual({ is: "wrong", why: "SOURCES_DISAGREE: Text." });
  trouble = (method) => {
    if (method === "eth_call") throw nodeError(-32_000, "header not found");
  };
  const unchecked = { is: "unchecked", why: "the node didn't answer" };
  expect(await ask(v3Pool, "NO_POOLS")).toEqual(unchecked);

  // Some nodes don't run code that isn't on the chain, and nobody can try a sale there.
  const refused = nodeError(3, "execution reverted");
  const { pool } = v4Pool(IN_SWAPS);
  trouble = (method, to) => {
    if (method === "eth_call" && to === undefined) throw refused;
  };
  expect(await ask(pool, "NO_POOLS")).toEqual(unchecked);
  // Uniswap's and Kireal's own contracts always say something.
  trouble = (method, to) => {
    if (method === "eth_call" && to === MULTICALL3) throw refused;
  };
  expect(await ask(v3Pool, "NOTHING_SELLABLE")).toEqual(unchecked);
});
