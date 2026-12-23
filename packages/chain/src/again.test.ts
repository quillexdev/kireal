import { type Address, KirealError, sqrtPriceAtTick } from "@kireal/engine";
import { locksAbi } from "@kireal/engine/abi";
import { createPublicClient, custom, HttpRequestError, TimeoutError, toHex } from "viem";
import { describe, expect, it } from "vitest";
import { erc20Abi, poolStorageAbi, v3FactoryAbi, v3PoolAbi } from "./abis.ts";
import { type AgainOptions, type AgainProgress, NodeProblem, nodeProblem, readAgain } from "./again.ts";
import { buildSnapshot } from "./build.ts";
import { DEAD, ETH, MAINNET, type UniswapContracts } from "./config.ts";
import { type V4Pool, v4PoolId } from "./pools-v4.ts";
import { contract, FakeChain, nodeError } from "./testing.ts";

const uniswap: UniswapContracts = { ...MAINNET.uniswap, v2Factory: null };
/** Below WETH, so a sale lowers the price of its v3 pool. */
const TOKEN = `0x${"01".repeat(20)}` as Address;
const V3_POOL = `0x${"33".repeat(20)}` as Address;
const LOCKS = `0x${"10".repeat(20)}` as Address;
const BLOCK = 900n;
const START = 1_799_999_000n;

const key = { currency0: ETH, currency1: TOKEN, fee: 500, tickSpacing: 10, hooks: ETH };
const V4_POOL: V4Pool = { ...key, id: v4PoolId(key) };

/** A chain with one token, which has a v3 pool and a v4 pool. Everything that a test changes is in here. */
function world() {
  const fake = new FakeChain();
  const now = {
    supply: 10n ** 24n,
    balances: new Map<string, bigint>([
      [V3_POOL, 3n * 10n ** 20n],
      [uniswap.poolManager, 2n * 10n ** 20n],
    ]),
    /** What crossing each tick of the v3 pool changes. */
    ticks: new Map([
      [-1_200, 10n ** 18n],
      [-600, 5n * 10n ** 17n],
    ]),
    price: sqrtPriceAtTick(0),
    locks: [] as { token: Address; total: bigint; released: bigint }[],
    /** What the contract says too much when it's asked for the sum of a token's locks. */
    miscounted: 0n,
    /** How often a lock was read. */
    locksRead: 0,
  };
  const flags = (word: number) =>
    [...now.ticks.keys()]
      .map((tick) => tick / 60 - word * 256)
      .filter((bit) => bit >= 0 && bit < 256)
      .reduce((sum, bit) => sum | (1n << BigInt(bit)), 0n);
  fake.contracts.set(
    TOKEN,
    contract(erc20Abi, {
      symbol: () => "TEST",
      name: () => "Test Token",
      decimals: () => 18,
      totalSupply: () => now.supply,
      balanceOf: (account: Address) => now.balances.get(account.toLowerCase()) ?? 0n,
    }),
  );
  fake.contracts.set(
    uniswap.v3Factory,
    contract(v3FactoryAbi, {
      feeAmountTickSpacing: (fee: number) => (fee === 3000 ? 60 : 0),
      getPool: (_: Address, other: Address, fee: number) =>
        fee === 3000 && other.toLowerCase() === uniswap.weth ? V3_POOL : ETH,
    }),
  );
  fake.contracts.set(
    V3_POOL,
    contract(v3PoolAbi, {
      slot0: () => [now.price, 0, 0, 1, 1, 0, true],
      liquidity: () => 15n * 10n ** 17n,
      tickBitmap: flags,
      ticks: (tick: number) => [1n, now.ticks.get(tick) ?? 0n, 0n, 0n, 0n, 0n, 0, true],
    }),
  );
  fake.contracts.set(
    uniswap.poolManager,
    contract(poolStorageAbi, {
      // The first question about a v4 pool is for its price and its liquidity. It has no ticks.
      extsload: (slots: readonly string[]) =>
        slots.map((_, i) => {
          const slot0 = sqrtPriceAtTick(0) | (500n << 208n);
          return toHex(slots.length > 2 ? 0n : i === 0 ? slot0 : 10n ** 18n, { size: 32 });
        }),
    }),
  );
  const lockContract = contract(locksAbi, {
    lockCount: () => BigInt(now.locks.length),
    lockedOf: (token: Address) =>
      now.locks
        .filter((lock) => lock.token === token.toLowerCase())
        .reduce((sum, { total, released }) => sum + total - released, now.miscounted),
    getLock: (id: bigint) => {
      now.locksRead++;
      const times = { start: START, cliff: START, duration: 10_000n };
      return { ...now.locks[Number(id) - 1], ...times, beneficiary: ETH, creator: ETH, transferable: false };
    },
  });
  const lock = (...locks: { token: Address; total: bigint }[]) => {
    now.locks = locks.map((one) => ({ ...one, released: 0n }));
    const own = locks.filter(({ token }) => token === TOKEN);
    now.balances.set(
      LOCKS,
      own.reduce((sum, { total }) => sum + total, 0n),
    );
    fake.contracts.set(LOCKS, lockContract);
  };

  /** What Kireal would publish now. */
  const publish = async (chainId = 46630) => {
    const { bytes } = await buildSnapshot(fake.client, {
      token: TOKEN,
      quote: "ETH",
      block: BLOCK,
      config: { chainId, uniswap, poolManagerBlock: 0n },
      v4Pools: [V4_POOL],
      locks: fake.contracts.has(LOCKS) ? { contract: LOCKS, ids: [], next: 1n } : null,
    });
    now.locksRead = 0;
    fake.requests.length = 0;
    return { snapshot: bytes, blockHash: fake.hashOf(BLOCK), v4Pools: [V4_POOL] };
  };
  type Published = Awaited<ReturnType<typeof publish>>;
  const read = (published: Published, options: Partial<AgainOptions> = {}) =>
    readAgain(fake.client, published, { uniswap, locks: LOCKS, ...options });
  return { fake, now, lock, publish, read };
}

/** The code of the problem that some work ends with. */
const problemOf = (work: Promise<unknown>) =>
  work.then(
    () => "no problem",
    (error) => (error instanceof NodeProblem || error instanceof KirealError ? error.code : String(error)),
  );

describe("readAgain", () => {
  it("finds the same inputs at the same block, and says how far it is", async () => {
    const { fake, read, publish } = world();
    const published = await publish();
    const seen: AgainProgress[] = [];
    expect(await read(published, { onProgress: (progress) => seen.push(progress) })).toEqual({ status: "same" });
    expect(new Set(fake.requests.map(({ block }) => block))).toEqual(new Set([BLOCK]));
    expect([...new Set(seen.map(({ stage }) => stage))]).toEqual(["finding", "reading", "comparing"]);
    const counts = seen.map(({ requests }) => requests);
    expect(counts).toEqual([...counts].sort((a, b) => a - b));
    // The chain ID isn't among the requests that the fake chain counts.
    expect(counts.at(-1)).toBe(fake.requests.length + 1);
  });

  it("names every line that isn't the same, in the order of the file", async () => {
    const { now, read, publish } = world();
    const published = await publish();
    now.supply += 1n;
    now.balances.set(DEAD, 7n);
    now.balances.delete(V3_POOL);
    now.ticks.set(-600, 4n);
    now.ticks.delete(-1_200);
    now.ticks.set(-60, 9n);
    const price = `p,v3,${V3_POOL},1,${now.price},0,${15n * 10n ** 17n},3000,60`;
    expect(await read(published)).toEqual({
      status: "differs",
      differences: [
        { published: `supply,${10n ** 24n}`, read: `supply,${10n ** 24n + 1n}`, pool: null },
        { published: null, read: `x,${DEAD},burn,7`, pool: null },
        { published: `x,${V3_POOL},pool,${3n * 10n ** 20n}`, read: null, pool: null },
        { published: `i,-1200,${10n ** 18n}`, read: null, pool: V3_POOL },
        { published: `i,-600,${5n * 10n ** 17n}`, read: "i,-600,4", pool: V3_POOL },
        { published: null, read: "i,-60,9", pool: V3_POOL },
      ],
    });
    // The number of ticks stands in the pool's own line.
    now.ticks.delete(-60);
    expect(await read(published)).toMatchObject({
      differences: expect.arrayContaining([{ published: `${price},2`, read: `${price},1`, pool: V3_POOL }]),
    });
  });

  it("says when there couldn't be a report", async () => {
    const { fake, now, read, publish } = world();
    const published = await publish();
    now.balances.set(DEAD, now.supply);
    expect(await read(published)).toEqual({ status: "impossible", code: "BAD_SUPPLY" });
    fake.contracts.delete(TOKEN);
    expect(await read(published)).toEqual({ status: "impossible", code: "TOKEN_NOT_FOUND" });
  });

  it("only accepts v4 pools whose ID proves what they are", async () => {
    const { fake, read, publish } = world();
    const published = await publish();
    const other = { ...key, currency0: `0x${"99".repeat(20)}` as Address };
    const strange = { ...other, id: v4PoolId(other) };
    const swapped = new TextDecoder().decode(published.snapshot).replace(V4_POOL.id, strange.id);
    for (const wrong of [
      { ...published, v4Pools: [] },
      { ...published, v4Pools: [{ ...V4_POOL, tickSpacing: 60 }] },
      // A real pool, but not one that pays ETH.
      { ...published, snapshot: new TextEncoder().encode(swapped), v4Pools: [strange] },
    ]) {
      expect(await problemOf(read(wrong))).toBe("BAD_POOLS");
    }
    expect(fake.requests).toEqual([]);
  });
});

describe("the node", () => {
  it("has to be on the same chain", async () => {
    const { read, publish } = world();
    await expect(read(await publish(1))).rejects.toMatchObject({ code: "OTHER_CHAIN", said: "46630" });
  });

  it("has to have the same block", async () => {
    const { fake, read, publish } = world();
    const published = await publish();
    expect(await problemOf(read({ ...published, blockHash: fake.hashOf(1n) }))).toBe("OTHER_BLOCK");
    fake.block = 800n;
    await expect(read(published)).rejects.toMatchObject({ code: "BEHIND", said: "800" });
  });

  it("has to have the same block all the time, also if somebody else answers for it later", async () => {
    const { fake, read, publish } = world();
    const published = await publish();
    let looks = 0;
    const hashes = [published.blockHash, fake.hashOf(1n)] as const;
    fake.hashOf = () => hashes[looks++ === 0 ? 0 : 1];
    expect(await problemOf(read(published))).toBe("OTHER_BLOCK");
  });

  it("may have forgotten the block, or only what the contracts held", async () => {
    const { fake, read, publish } = world();
    const published = await publish();
    fake.before = (method) => {
      if (method === "eth_getBlockByNumber" && fake.requests.at(-1)?.block === BLOCK) {
        throw nodeError(-32_000, "header not found");
      }
    };
    expect(await problemOf(read(published))).toBe("FORGOTTEN");
    fake.before = (method) => {
      if (method === "eth_call") throw nodeError(-32_000, "missing trie node 12ab (path )");
    };
    expect(await problemOf(read(published))).toBe("FORGOTTEN");
  });

  it("may be something else than a node, or a broken one", async () => {
    const { fake, now, lock, publish } = world();
    const published = await publish();
    const transport = custom({ request: async () => "<html>" }, { retryCount: 0 });
    const website = readAgain(createPublicClient({ transport }), published, { uniswap, locks: LOCKS });
    expect(await problemOf(website)).toBe("NO_ANSWER");
    lock({ token: TOKEN, total: 10n ** 20n });
    now.miscounted = 1n;
    expect(await problemOf(readAgain(fake.client, published, { uniswap, locks: LOCKS }))).toBe("BROKEN");
    now.miscounted = 0n;
    fake.contracts.delete(uniswap.v3Factory);
    expect(await problemOf(readAgain(fake.client, published, { uniswap, locks: LOCKS }))).toBe("BROKEN");
  });
});

describe("locks", () => {
  const FOREIGN = { token: `0x${"77".repeat(20)}` as Address, total: 5n };
  const OWN = { token: TOKEN, total: 10n ** 20n };
  const list = (ids: readonly bigint[] | null) => {
    const asked: Address[] = [];
    const listLocks = async (token: Address) => {
      asked.push(token);
      if (!ids) throw new Error("The API is away");
      return ids;
    };
    return { asked, listLocks };
  };

  it("are all read from the contract as long as there aren't too many", async () => {
    const { now, lock, read, publish } = world();
    lock(OWN, FOREIGN, OWN);
    const published = await publish();
    const { asked, listLocks } = list([1n]);
    expect(await read(published, { listLocks })).toEqual({ status: "same" });
    expect([asked, now.locksRead]).toEqual([[], 3]);
    lock(OWN, FOREIGN);
    expect(await read(published, { listLocks })).toMatchObject({
      differences: [{ published: expect.stringMatching(/^x,0x(10)+,lock,\d+$/), read: expect.stringMatching(/^x,/) }],
    });
  });

  it("come from a list where there are too many, but the contract has the last word", async () => {
    const { now, lock, read, publish } = world();
    const many = Array.from({ length: 2_100 }, () => FOREIGN);
    lock(OWN, ...many, OWN);
    const published = await publish();
    for (const [ids, count] of [
      [[1n, 2_102n], 2],
      // The list leaves one out, or it can't be read. Then every lock is read after all.
      [[1n], 1 + 2_102],
      [null, 2_102],
    ] as const) {
      now.locksRead = 0;
      const { asked, listLocks } = list(ids);
      expect(await read(published, { listLocks })).toEqual({ status: "same" });
      expect([asked, now.locksRead]).toEqual([[TOKEN], count]);
    }
    // Nobody needs a list for a token that has no locks.
    lock(...many, FOREIGN);
    const without = await publish();
    const { asked, listLocks } = list([]);
    expect(await read(without, { listLocks })).toEqual({ status: "same" });
    expect([asked, now.locksRead]).toEqual([[], 0]);
  });
});

describe("nodeProblem", () => {
  it("tells apart what nodes say", () => {
    const said = (code: number, message: string) => nodeProblem(nodeError(code, message))?.code;
    for (const message of [
      "historical state 0xab is not available",
      "missing trie node 12ab (path ) state 0x12 is not available, not found",
      "header not found",
      "Archive requests require a personal token",
      "state has been pruned",
      "old data not available due to pruning",
      "No state available for block 0x12",
    ]) {
      expect([message, said(-32_000, message)]).toEqual([message, "FORGOTTEN"]);
    }
    for (const message of ["Too Many Requests", "daily request count exceeded", "rate limit reached"]) {
      expect([message, said(-32_000, message)]).toEqual([message, "BUSY"]);
    }
    expect(said(-32_005, "slow down")).toBe("BUSY");
    expect(said(-32_000, "Must be authenticated!")).toBe("CLOSED");
    expect(said(-32_000, "exceeds block gas limit")).toBe("NO_ANSWER");
    expect(nodeProblem(nodeError(-32_000, "x".repeat(500)))?.said).toHaveLength(200);
    // It ends up on a page or in a terminal, which could take it for a command.
    expect(nodeProblem(nodeError(-32_000, "\u001b[2J no\n\u202e idea "))?.said).toBe("[2J no idea");
    expect(nodeProblem(nodeError(-32_000, undefined as unknown as string))).toMatchObject({ code: "NO_ANSWER" });
  });

  it("knows what an HTTP status means, and ignores the page that comes with it", () => {
    const answered = (status?: number) =>
      nodeProblem(new HttpRequestError({ url: "https://node", details: "state header", ...(status && { status }) }));
    expect([401, 403, 429, 404, 500, undefined].map((status) => answered(status)?.code)).toEqual([
      "CLOSED",
      "CLOSED",
      "BUSY",
      "NO_ANSWER",
      "NO_ANSWER",
      "NO_ANSWER",
    ]);
    expect(answered(404)?.said).toBe(null);
    expect(nodeProblem(new TimeoutError({ body: {}, url: "https://node" }))?.code).toBe("NO_ANSWER");
  });

  it("leaves other errors alone", () => {
    expect(nodeProblem(new Error("a bug"))).toBe(null);
    const own = new NodeProblem("BEHIND", "5");
    expect(nodeProblem(own)).toBe(own);
    expect(own.message).toBe("BEHIND: 5");
  });
});
