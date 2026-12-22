import { type ChainConfig, ETH, MAINNET, type QuoteAsset, type V4Pool, v4PoolId } from "@kireal/chain";
import { chainCursors, locks, type Queries, v4Pools } from "@kireal/db";
import { createTestDatabase, type TestDatabase } from "@kireal/db/testing";
import type { Address } from "@kireal/engine";
import { afterEach, beforeEach, describe, expect, inject, it } from "vitest";
import { readKnown } from "./known.ts";

const { weth: WETH, usdg } = MAINNET.uniswap;
const USDG = usdg as Address;
const address = (byte: string) => `0x${byte.repeat(20)}` as Address;
// One token below both WETH and USDG, one between them, and one above. Pools name the lower address first.
const [LOW, MIDDLE, HIGH] = [address("01"), address("33"), address("99")];
const LOCKS = address("aa");
const NAMES = new Map([
  [ETH, "ETH"],
  [WETH, "WETH"],
  [USDG, "USDG"],
  [LOW, "LOW"],
  [MIDDLE, "MIDDLE"],
  [HIGH, "HIGH"],
]);

let database: TestDatabase;
beforeEach(async () => {
  database = await createTestDatabase(inject("databaseUrl"));
});
afterEach(() => database.close());

const read = (
  token: Address,
  { quote = "ETH", contract = null, block = 0n, config = MAINNET } = {} as {
    quote?: QuoteAsset;
    contract?: Address | null;
    block?: bigint;
    config?: ChainConfig;
  },
) => readKnown(database.db, config, contract, { token, quote }, block);

describe("the v4 pools of a token", () => {
  /** A pool for every two of the six currencies. Each has its own fee, spacing and hook. */
  const all: V4Pool[] = [...NAMES.keys()].flatMap((one, i) =>
    [...NAMES.keys()].slice(i + 1).map((other, n) => {
      const [currency0, currency1] = [one, other].sort() as [Address, Address];
      const hooks = n % 2 === 0 ? ETH : address(`0${n}`);
      const key = { currency0, currency1, fee: n === 3 ? 0x800000 : 100 * i + n, tickSpacing: 1 + 10 * i + n, hooks };
      return { id: v4PoolId(key), ...key };
    }),
  );
  beforeEach(() => database.db.insert(v4Pools).values(all.map((p) => ({ ...p, blockNumber: 1n }))));

  it("are those in which it's sold for exactly this asset, on either side of the pool", async () => {
    const pairs = async (token: Address, quote: QuoteAsset) => {
      const { v4Pools: found } = await read(token, { quote });
      return found.map((p) => `${NAMES.get(p.currency0)}/${NAMES.get(p.currency1)}`).sort();
    };
    expect(all).toHaveLength(15);
    expect(await pairs(LOW, "ETH")).toEqual(["ETH/LOW", "LOW/WETH"]);
    expect(await pairs(LOW, "USDG")).toEqual(["LOW/USDG"]);
    expect(await pairs(MIDDLE, "ETH")).toEqual(["ETH/MIDDLE", "WETH/MIDDLE"]);
    expect(await pairs(MIDDLE, "USDG")).toEqual(["MIDDLE/USDG"]);
    expect(await pairs(HIGH, "ETH")).toEqual(["ETH/HIGH", "WETH/HIGH"]);
    expect(await pairs(HIGH, "USDG")).toEqual(["USDG/HIGH"]);
    // The assets are tokens too, and one can be sold for the other.
    expect(await pairs(WETH, "USDG")).toEqual(["WETH/USDG"]);
    expect(await pairs(USDG, "ETH")).toEqual(["ETH/USDG", "WETH/USDG"]);
    expect(await pairs(address("77"), "ETH")).toEqual([]);
  });

  it("come with the whole key that their ID is made of", async () => {
    const { v4Pools: found } = await read(MIDDLE);
    expect(found).toHaveLength(2);
    for (const pool of found) {
      expect(pool).toEqual(all.find(({ id }) => id === pool.id));
      expect(v4PoolId(pool)).toBe(pool.id);
    }
  });

  it("start with the oldest one, and are the same list every time", async () => {
    const key = { currency0: ETH, currency1: address("55"), tickSpacing: 1, hooks: ETH };
    const pools = [7n, 3n, 5n, 3n, 9n, 1n].map((blockNumber, fee) => ({ ...key, fee, blockNumber }));
    const rows = pools.map((pool) => ({ id: v4PoolId(pool), ...pool }));
    await database.db.insert(v4Pools).values(rows);
    const { v4Pools: found } = await read(address("55"));
    const inOrder = rows.toSorted((a, b) => Number(a.blockNumber - b.blockNumber) || (a.id < b.id ? -1 : 1));
    expect(found.map(({ id }) => id)).toEqual(inOrder.map(({ id }) => id));
  });

  it("are none for USDG on a chain that doesn't have it", async () => {
    const config = { ...MAINNET, uniswap: { ...MAINNET.uniswap, usdg: null } };
    expect((await read(MIDDLE, { quote: "USDG", config })).v4Pools).toEqual([]);
    expect((await read(MIDDLE, { quote: "ETH", config })).v4Pools).toHaveLength(2);
  });
});

describe("the locks of a token", () => {
  const lock = (id: bigint, token: Address) => ({
    id,
    token,
    creator: HIGH,
    beneficiary: HIGH,
    total: 1n,
    startAt: 1,
    cliffAt: 1,
    duration: 3_600,
    transferable: false,
    createdTx: "0x01" as const,
    createdBlock: 1n,
    createdAt: new Date(),
  });

  it("are its own, with the first ID that the index hasn't seen for any token", async () => {
    const known = async (token: Address) => {
      const { locks: found } = await read(token, { contract: LOCKS });
      return found && { ...found, ids: [...found.ids].sort((a, b) => Number(a - b)) };
    };
    expect(await known(LOW)).toEqual({ contract: LOCKS, ids: [], next: 1n });
    await database.db
      .insert(locks)
      .values([lock(1n, LOW), lock(2n, HIGH), lock(7n, LOW), lock(10n, LOW), lock(12n, HIGH)]);
    expect(await known(LOW)).toEqual({ contract: LOCKS, ids: [1n, 7n, 10n], next: 13n });
    expect(await known(HIGH)).toEqual({ contract: LOCKS, ids: [2n, 12n], next: 13n });
    expect(await known(MIDDLE)).toEqual({ contract: LOCKS, ids: [], next: 13n });
  });

  it("are null while there is no contract", async () => {
    await database.db.insert(locks).values(lock(1n, LOW));
    expect((await read(LOW)).locks).toBeNull();
  });
});

describe("how much of the chain's history was searched for v4 pools", () => {
  const cursor = (stream: string, firstBlock: bigint, headBlock: bigint, db: Queries = database.db) =>
    db
      .insert(chainCursors)
      .values({ stream, firstBlock, headBlock, nextBlock: firstBlock })
      .onConflictDoUpdate({ target: chainCursors.stream, set: { firstBlock, headBlock, nextBlock: firstBlock } });

  it("belongs to exactly the pools that are given with it, while the indexer goes on", async () => {
    let running = true;
    // One new pool in every block.
    const indexer = (async () => {
      for (let fee = 1; running; fee++) {
        const key = { currency0: LOW, currency1: WETH, fee, tickSpacing: 1, hooks: ETH };
        await database.db.transaction(async (tx) => {
          await tx.insert(v4Pools).values({ id: v4PoolId(key), ...key, blockNumber: BigInt(fee) });
          await cursor("v4-pools", 0n, BigInt(fee), tx);
        });
      }
    })();
    const seen: [number, bigint | null][] = [];
    for (let i = 0; i < 150; i++) {
      const { v4Pools: found, indexedTo } = await read(LOW);
      seen.push([found.length, indexedTo]);
    }
    running = false;
    await indexer;
    expect(seen.filter(([pools, block]) => BigInt(pools) !== (block ?? 0n))).toEqual([]);
    expect(new Set(seen.map(([pools]) => pools)).size).toBeGreaterThan(10);
  });

  it("is nothing before the index of pools has started, however far the others are", async () => {
    await cursor("locks", 0n, 1_000_000n);
    await cursor("reports", 0n, 1_000_000n);
    expect((await read(LOW, { block: 1_000_000n })).percent).toBe(0);
  });

  it.each([
    // It's complete for a reader if it's at most two minutes behind, or already further than the report.
    { first: 0n, last: 1_000_000n, block: 1_000_000n, percent: 100 },
    { first: 0n, last: 1_000_000n, block: 1_001_200n, percent: 100 },
    { first: 0n, last: 1_000_000n, block: 400_000n, percent: 100 },
    { first: 9_070n, last: 9_069n, block: 9_070n, percent: 100 },
    // If anything more is missing, it never says 100.
    { first: 0n, last: 1_000_000n, block: 1_001_201n, percent: 99 },
    { first: 0n, last: 99_998_799n, block: 100_000_000n, percent: 99 },
    // It counts from the block where pools began, and rounds down.
    { first: 1_000n, last: 51_000n, block: 101_000n, percent: 50 },
    { first: 1_000n, last: 50_999n, block: 101_000n, percent: 49 },
    { first: 1_000n, last: 1_001n, block: 101_000n, percent: 0 },
    { first: 9_070n, last: 9_070n, block: 100_000n, percent: 0 },
    { first: 9_070n, last: 9_069n, block: 100_000n, percent: 0 },
  ])("from block $first to $last is $percent percent at block $block", async ({ first, last, block, percent }) => {
    await cursor("v4-pools", first, last);
    expect((await read(LOW, { block })).percent).toBe(percent);
  });
});
