import { readFileSync } from "node:fs";
import { ETH, LogReader, MAINNET, v4PoolId } from "@kireal/chain";
import { anchors, chainCursors, lockEvents, locks, v4Pools } from "@kireal/db";
import { createTestDatabase, type TestDatabase } from "@kireal/db/testing";
import type { Address, Hex } from "@kireal/engine";
import type { Log } from "@kireal/service-shared/log";
import { wantedStreams } from "@kireal/service-shared/progress";
import { asc, eq } from "drizzle-orm";
import { keccak256, type PublicClient, toHex } from "viem";
import { afterEach, beforeEach, describe, expect, inject, it, vi } from "vitest";
import { anchorStream } from "./anchors.ts";
import { blockTimes } from "./block-times.ts";
import { lockStream } from "./locks.ts";
import { follow, LeftOut, NOTHING, round, type Seen, type Stream, type StreamState } from "./stream.ts";
import { allStreams } from "./streams.ts";
import { v4PoolStream } from "./v4-pools.ts";

const { signal } = new AbortController();
const log = { info() {}, warn() {}, debug() {} } as unknown as Log;
const LOCKS = `0x${"10".repeat(20)}` as Address;
const REPORTS = `0x${"20".repeat(20)}` as Address;
const { poolManager, weth } = MAINNET.uniswap;
/** Room for everything. */
const LARGE = 1e15;

/** Repeatable random numbers. */
function randomFrom(seed: number) {
  let state = seed;
  return (below: number) => {
    state = (Math.imul(state, 1_103_515_245) + 12_345) >>> 0;
    return Math.floor((state / 2 ** 32) * below);
  };
}
type Random = ReturnType<typeof randomFrom>;
const account = (n: number) => `0x${(n + 1).toString(16).padStart(40, "0")}` as Address;

interface Event {
  readonly address: Address;
  readonly eventName: string;
  readonly args: Record<string, unknown>;
  readonly transactionHash: Hex;
}
interface Block {
  readonly number: bigint;
  readonly hash: Hex;
  readonly timestamp: bigint;
  readonly events: readonly Event[];
}

/** A chain whose newest blocks can be replaced, and whose RPC sometimes doesn't have the newest events yet. */
class FakeChain {
  blocks: Block[] = [];
  safe = 0;
  lag = 0;
  /** Contracts have code from this block on. */
  deployed = 0;
  private count = 0;

  constructor(private readonly random: Random) {
    this.mine(1);
  }

  mine(count: number, carried: readonly (readonly Event[])[] = []) {
    const waiting = [...carried];
    for (let i = 0; i < count; i++) {
      const events: Event[] = [];
      if (this.add(events) < this.deployed) continue;
      while (waiting.length > 0 && this.random(2)) events.push(...(waiting.shift() as Event[]));
      // Locks are numbered in their order, so nothing new gets ahead of what is still waiting.
      if (waiting.length === 0) for (let n = this.random(3); n > 0; n--) events.push(...this.act());
    }
  }
  /** Adds a block, and says which one it is. */
  add(events: readonly Event[]): number {
    const number = this.blocks.length;
    const hash = keccak256(toHex(`block ${number} ${this.count++}`));
    this.blocks.push({ number: BigInt(number), hash, timestamp: 1_800_000_000n + BigInt(number), events });
    return number;
  }
  /** Replaces the newest blocks. Their transactions may come back in other blocks, in the same order. */
  replace(depth: number) {
    const removed = this.blocks.splice(this.blocks.length - Math.min(depth, this.blocks.length - 1 - this.safe));
    const transactions = new Map<Hex, Event[]>();
    for (const event of removed.flatMap((b) => b.events)) {
      const { transactionHash } = event;
      transactions.set(transactionHash, [...(transactions.get(transactionHash) ?? []), event]);
    }
    // Later transactions can depend on earlier ones, so only the last ones get lost.
    this.mine(removed.length + this.random(3), [...transactions.values()].slice(0, this.random(transactions.size + 1)));
  }

  private state() {
    return expectedLocks(this.blocks);
  }
  private act(): Event[] {
    const transactionHash = keccak256(toHex(`tx ${this.count++}`));
    const event = (address: Address, eventName: string, args: Record<string, unknown>) => ({
      address,
      eventName,
      args,
      transactionHash,
    });
    switch (this.random(4)) {
      case 0: {
        const [currency0, currency1] = [
          [ETH, account(this.count)],
          [account(this.count), weth],
          [account(this.count), account(this.count + 1)],
        ][this.random(3)] as [Address, Address];
        const key = { currency0, currency1, fee: 3000, tickSpacing: 60, hooks: account(this.random(300)) };
        return [event(poolManager, "Initialize", { id: v4PoolId(key), ...key, sqrtPriceX96: 1n, tick: 0 })];
      }
      case 1: {
        const last = this.state().length;
        return Array.from({ length: 1 + this.random(3) }, (_, i) =>
          event(LOCKS, "LockCreated", {
            lockId: BigInt(last + 1 + i),
            token: account(this.random(5)),
            beneficiary: account(this.random(9)),
            creator: account(this.random(9)),
            total: 10n ** 30n,
            start: 1_700_000_000n,
            cliff: 1_700_000_000n,
            duration: 3_600n,
            transferable: true,
          }),
        );
      }
      case 2: {
        const all = this.state();
        const lock = all[this.random(all.length)];
        if (!lock) return [];
        const lockId = lock.id;
        if (lock.pendingBeneficiary && this.random(2)) {
          const args = { lockId, from: lock.beneficiary, to: lock.pendingBeneficiary };
          return [event(LOCKS, "BeneficiaryTransferred", args)];
        }
        if (this.random(2)) {
          const to = this.random(3) ? account(this.random(9)) : ETH;
          return [event(LOCKS, "BeneficiaryTransferStarted", { lockId, from: lock.beneficiary, to })];
        }
        const amount = BigInt(1 + this.random(1_000)) * 10n ** 20n;
        return [event(LOCKS, "LockReleased", { lockId, beneficiary: lock.beneficiary, amount })];
      }
      default:
        return [
          event(REPORTS, "ReportAnchored", {
            reportHash: keccak256(toHex(this.random(20))),
            token: account(this.random(5)),
            by: account(this.random(9)),
            // The contract doesn't check it, so a stranger can name the largest number of 64 bits.
            l2Block: this.random(2) ? 7n : 2n ** 64n - 1n,
            first: this.random(2) === 0,
          }),
        ];
    }
  }

  readonly client = {
    getBlock: async ({ blockNumber, blockTag }: { blockNumber?: bigint; blockTag?: string }) => {
      const at = blockTag === "safe" ? this.safe : blockTag === "latest" ? this.blocks.length - 1 : Number(blockNumber);
      const block = this.blocks[at];
      if (!block) throw new Error("no such block");
      return block;
    },
    getCode: async ({ blockNumber }: { blockNumber: bigint }) => (blockNumber >= this.deployed ? "0x60" : undefined),
    getLogs: async (query: { address: Address; fromBlock: bigint; toBlock: bigint }) => {
      const visible = this.blocks.length - this.lag;
      return this.blocks
        .slice(Number(query.fromBlock), Math.min(Number(query.toBlock) + 1, visible))
        .flatMap((block) =>
          block.events.flatMap((event, logIndex) =>
            event.address === query.address
              ? { ...event, logIndex, blockNumber: block.number, blockHash: block.hash }
              : [],
          ),
        );
    },
  } as unknown as PublicClient;
}

/** Locks of one token, and what happens to them. */
const created = (lockId: bigint, transaction = `lock ${lockId}`): Event => ({
  address: LOCKS,
  eventName: "LockCreated",
  args: {
    ...{ lockId, token: account(1), beneficiary: account(2), creator: account(3), total: 1n },
    ...{ start: 1_700_000_000n, cliff: 1_700_000_000n, duration: 3_600n, transferable: false },
  },
  transactionHash: keccak256(toHex(transaction)),
});
const offered = (lockId: bigint, to: number): Event => ({
  address: LOCKS,
  eventName: "BeneficiaryTransferStarted",
  args: { lockId, from: account(2), to: account(to) },
  transactionHash: keccak256(toHex(`offer ${lockId} ${to}`)),
});
const released = (lockId: bigint, amount: bigint): Event => ({
  address: LOCKS,
  eventName: "LockReleased",
  args: { lockId, beneficiary: account(2), amount },
  transactionHash: keccak256(toHex(`release ${lockId} ${amount}`)),
});
const anchored = (report: bigint): Event => ({
  address: REPORTS,
  eventName: "ReportAnchored",
  args: { reportHash: toHex(report, { size: 32 }), token: account(1), by: account(2), l2Block: 7n, first: true },
  transactionHash: keccak256(toHex(`anchor ${report}`)),
});

/** The rules of KirealLocks, applied to the events one after another. */
function expectedLocks(blocks: readonly Block[]) {
  const all = new Map<unknown, { id: bigint; beneficiary: unknown; pendingBeneficiary: unknown; released: bigint }>();
  for (const { eventName, args } of blocks.flatMap((b) => b.events)) {
    const id = args.lockId as bigint;
    const lock = all.get(id);
    if (eventName === "LockCreated") {
      all.set(id, { id, beneficiary: args.beneficiary, pendingBeneficiary: null, released: 0n });
    } else if (!lock) continue;
    else if (eventName === "LockReleased") lock.released += args.amount as bigint;
    else if (eventName === "BeneficiaryTransferStarted") lock.pendingBeneficiary = args.to === ETH ? null : args.to;
    else if (eventName === "BeneficiaryTransferred") {
      lock.beneficiary = args.to;
      lock.pendingBeneficiary = null;
    }
  }
  return [...all.values()].sort((a, b) => Number(a.id - b.id));
}

let database: TestDatabase;
beforeEach(async () => {
  database = await createTestDatabase(inject("databaseUrl"));
});
afterEach(() => database.close());

function streamsOf(chain: FakeChain, startRange = 7n, maxRange = 50n): Stream[] {
  const reader = () => new LogReader([], { clients: [chain.client], startRange, maxRange });
  const times = blockTimes(chain.client);
  return [
    v4PoolStream({ ...MAINNET, poolManagerBlock: 0n }, reader()),
    lockStream(LOCKS, 0n, reader(), times),
    anchorStream(REPORTS, 0n, reader(), times),
  ];
}
class Indexer {
  private readonly seen = new Map<string, Seen>();
  readonly states = new Map<string, StreamState>();
  /** What the streams said when their node had left something out. */
  readonly leftOut: string[] = [];
  volumeBytes = LARGE;
  constructor(
    private readonly chain: FakeChain,
    private readonly target: TestDatabase,
    readonly streams = streamsOf(chain),
  ) {}

  /** Lets every stream run until it has nothing left to do, or until its node leaves something out. */
  async catchUp() {
    for (const stream of this.streams) {
      try {
        await this.run(stream);
      } catch (error) {
        if (!(error instanceof LeftOut)) throw error;
        this.leftOut.push(error.message);
      }
    }
  }
  private async run(stream: Stream) {
    const report = (name: string, state: StreamState) => void this.states.set(name, state);
    const { db } = this.target;
    const options = { db, client: this.chain.client, signal, report, volumeBytes: this.volumeBytes };
    for (let more = true; more; ) {
      const result = await round(stream, options, this.seen.get(stream.name) ?? NOTHING);
      this.seen.set(stream.name, result.seen);
      more = result.more;
    }
  }
}
/** What a stream reads and stores, in this order. */
function watch(stream: Stream) {
  const calls: string[] = [];
  const read: Stream["read"] = async (from, ...rest) => {
    const reading = await stream.read(from, ...rest);
    calls.push(`read ${from}-${reading.to}`);
    const store: typeof reading.store = async (tx, range) => {
      calls.push(`store ${range.from}-${range.to ?? ""}`);
      await reading.store(tx, range);
    };
    return { ...reading, store };
  };
  return { calls, stream: { ...stream, read } };
}
async function contents({ db }: TestDatabase) {
  return {
    pools: await db.select().from(v4Pools).orderBy(asc(v4Pools.id)),
    locks: await db.select().from(locks).orderBy(asc(locks.id)),
    events: await db.select().from(lockEvents).orderBy(asc(lockEvents.blockNumber), asc(lockEvents.logIndex)),
    anchors: await db.select().from(anchors).orderBy(asc(anchors.blockNumber), asc(anchors.logIndex)),
  };
}
/** What a database contains that starts from nothing. */
async function contentsAnew(chain: FakeChain, streams = streamsOf(chain)) {
  const fresh = await createTestDatabase(inject("databaseUrl"));
  await new Indexer(chain, fresh, streams).catchUp();
  const found = await contents(fresh);
  await fresh.close();
  return found;
}

describe("indexer", () => {
  it("always ends with what the chain says, through replaced blocks and slow nodes", async () => {
    let leftOut = 0;
    for (let seed = 1; seed <= 12; seed++) {
      const random = randomFrom(seed);
      const chain = new FakeChain(random);
      const indexer = new Indexer(chain, database);
      for (let step = 0; step < 15; step++) {
        chain.mine(1 + random(12));
        if (random(2)) chain.replace(1 + random(10));
        // A node can be behind, but it has the final blocks.
        chain.lag = Math.min(random(random(3) ? 4 : 20), chain.blocks.length - 1 - chain.safe);
        await indexer.catchUp();
        chain.safe = Math.min(chain.safe + random(15), chain.blocks.length - 1 - chain.lag);
      }
      chain.lag = 0;
      // The newest second of blocks is left for the next round, so give it a few empty ones.
      for (let i = 0; i < 3; i++) chain.add([]);
      leftOut += indexer.leftOut.length;
      await indexer.catchUp();
      const actual = await contents(database);

      // The changing part of each lock, computed independently.
      const expected = expectedLocks(chain.blocks);
      expect(expected.length).toBeGreaterThan(5);
      expect(
        actual.locks.map(({ id, beneficiary, pendingBeneficiary, released }) => ({
          id,
          beneficiary,
          pendingBeneficiary,
          released,
        })),
      ).toEqual(expected);
      const events = chain.blocks.flatMap((b) => b.events);
      const of = (address: Address) => events.filter((e) => e.address === address).length;
      const usable = events.filter((e) => e.args.currency0 === ETH || e.args.currency1 === weth);
      expect(actual.pools.map((p) => p.id)).toEqual(usable.map((e) => e.args.id as Hex).sort());
      expect([actual.events.length, actual.anchors.length]).toEqual([of(LOCKS), of(REPORTS)]);

      expect(await contentsAnew(chain)).toEqual(actual);
      await database.pool.query("truncate chain_cursors, v4_pools, locks, lock_events, anchors");
    }
    expect(leftOut).toBeGreaterThan(5);
  });

  it("works through blocks that can still change in parts, and writes only from the first change on", async () => {
    const chain = new FakeChain(randomFrom(21));
    chain.mine(100);
    chain.add([]);
    chain.safe = 10;
    const { calls, stream } = watch(streamsOf(chain, 20n, 20n)[1] as Stream);
    const indexer = new Indexer(chain, database, [stream]);
    /** What it does to catch up, and whether everything is right then. */
    const look = async () => {
      calls.length = 0;
      await indexer.catchUp();
      const { locks, events } = await contentsAnew(chain, [streamsOf(chain)[1] as Stream]);
      expect(await contents(database)).toMatchObject({ locks, events });
      return [...calls];
    };
    const parts = ["11-30", "31-50", "51-70", "71-90"];
    // Each part is stored before the next one is read, so there's only one of them in the memory.
    expect(await look()).toEqual([
      ...["read 0-10", "store 0-10"],
      ...parts.flatMap((part) => [`read ${part}`, `store ${part}`]),
      ...["read 91-100", "store 91-"],
    ]);
    expect(await look()).toEqual([...parts.map((part) => `read ${part}`), "read 91-100"]);

    const newest = chain.add([released(1n, 5n)]);
    chain.add([]);
    expect([newest, await look()]).toEqual([
      102,
      [...parts.map((part) => `read ${part}`), "read 91-102", "store 102-"],
    ]);

    const isAboutLocks = (block?: Block) => block?.events.some(({ address }) => address === LOCKS) ?? false;
    const before = [...chain.blocks];
    chain.replace(45);
    const last = chain.blocks.length - 2;
    const first = chain.blocks.findIndex(
      (block, n) => block.hash !== before[n]?.hash && (isAboutLocks(before[n]) || isAboutLocks(block)),
    );
    expect([first > 50, first <= 70, last > 100]).toEqual([true, true, true]);
    const after = (await look()).slice(2);
    expect(after.slice(0, 4)).toEqual(["read 51-70", `store ${first}-70`, "read 71-90", "store 71-90"]);
    expect(after.at(-1)).toMatch(/^store \d+-$/);

    // A chain can also get shorter, and then nothing may stay of what came after.
    chain.add([released(2n, 5n)]);
    chain.add([]);
    await look();
    const shorter = chain.blocks.length - 12;
    const gone = chain.blocks.findIndex((block, n) => n > shorter - 2 && isAboutLocks(block));
    chain.blocks.length = shorter;
    expect((await look()).at(-1)).toBe(`store ${gone}-`);
  });

  it("leaves rows alone that were right before their blocks became final, and no others", async () => {
    const chain = new FakeChain(randomFrom(22));
    chain.mine(100);
    chain.safe = 10;
    const { calls, stream } = watch(streamsOf(chain, 20n, 20n)[1] as Stream);
    const indexer = new Indexer(chain, database, [stream]);
    const look = async () => {
      calls.length = 0;
      await indexer.catchUp();
      const { locks, events } = await contentsAnew(chain, [streamsOf(chain)[1] as Stream]);
      expect(await contents(database)).toMatchObject({ locks, events });
      return calls.filter((call) => call.startsWith("store"));
    };
    await look();
    chain.safe = 65;
    expect(await look()).toEqual([]);
    expect(calls).toEqual(["read 11-30", "read 31-50", "read 51-65", "read 66-85", "read 86-99"]);
    // And the blocks after them can still change.
    chain.replace(20);
    expect(await look()).toHaveLength(2);

    // Everything after a block that isn't the same any more is written again, also what isn't final yet.
    chain.replace(30);
    chain.safe = chain.blocks.length - 6;
    const stored = await look();
    expect(stored.length).toBeGreaterThan(1);
    expect(stored.at(-1)).toBe(`store ${chain.safe + 1}-`);

    // If somebody has moved the cursor, all rows are written again, even if they were right a moment ago.
    await database.pool.query("update locks set released = 7");
    await database.pool.query("update chain_cursors set next_block = first_block, head_block = first_block - 1");
    expect((await look())[0]).toBe("store 0-19");
    // Also where nothing has happened, because there can be rows that somebody has invented.
    const quiet = chain.add([]);
    chain.safe = chain.add([]);
    chain.add([]);
    await look();
    await database.pool.query(`
      update chain_cursors set next_block = ${quiet}, head_block = ${quiet - 1};
      insert into lock_events select (jsonb_populate_record(e, '{"tx_hash": "0x", "block_number": ${quiet}}')).*
        from lock_events e limit 1`);
    expect((await look())[0]).toBe(`store ${quiet}-${chain.safe}`);
  });

  it("keeps its rows if a node leaves out events that were there before, and asks another one", async () => {
    const chain = new FakeChain(() => 0);
    for (let n = 1n; n <= 60n; n++) chain.add([created(n), anchored(n), released(n, 1n), anchored(n + 100n)]);
    let known = 1_000;
    const asked: string[] = [];
    /** After the first blocks, it only knows the first half of the events. */
    const behind = {
      ...chain.client,
      getLogs: async (query: never) => {
        asked.push("behind");
        const logs = (await chain.client.getLogs(query)) as unknown as { blockNumber: bigint; logIndex: number }[];
        return logs.filter(({ blockNumber, logIndex }) => blockNumber <= known || logIndex < 2);
      },
    } as unknown as PublicClient;
    const other = {
      ...chain.client,
      getLogs: (query: never) => {
        asked.push("other");
        return chain.client.getLogs(query);
      },
    } as unknown as PublicClient;
    let now = 0;
    const sleep = async (ms: number) => {
      now += ms;
    };
    const reader = () => new LogReader([], { clients: [behind, other], startRange: 100n, now: () => now, sleep });
    const times = blockTimes(chain.client);
    for (const stream of [lockStream(LOCKS, 0n, reader(), times), anchorStream(REPORTS, 0n, reader(), times)]) {
      const indexer = new Indexer(chain, database, [stream]);
      const count = async () => {
        await indexer.catchUp();
        const { events, anchors } = await contents(database);
        return (stream.name === "locks" ? events : anchors).length;
      };
      chain.safe = 20;
      // What was left out from the beginning is welcome as soon as somebody knows it.
      known = 30;
      expect(await count()).toBe(89);
      known = 1_000;
      expect(await count()).toBe(118);
      const before = await contents(database);

      // Before its blocks are final, and when they become final.
      for (const safe of [20, 40]) {
        chain.safe = safe;
        known = 30;
        asked.length = 0;
        await indexer.catchUp();
        expect([asked, indexer.leftOut.at(-1)]).toEqual([["behind"], "Events of block 31 are missing"]);
        expect(await contents(database)).toEqual(before);
        await indexer.catchUp();
        expect(new Set(asked.slice(1))).toEqual(new Set(["other"]));
        expect(await contents(database)).toEqual(before);
        // Later it gets another chance.
        known = 1_000;
        now += 60_000;
        await indexer.catchUp();
        expect(asked.at(-1)).toBe("behind");
      }
      expect(indexer.leftOut).toHaveLength(2);
    }
  });

  it("finds a lock that a node has left out by its number, and goes back for it", async () => {
    // It shows as soon as there's another lock, or when something happens to it.
    for (const { missing, next, isFinal, cursor } of [
      { missing: 4n, next: created(5n), isFinal: true, cursor: { nextBlock: 13n, headBlock: 12n } },
      { missing: 4n, next: released(4n, 7n), isFinal: true, cursor: { nextBlock: 13n, headBlock: 12n } },
      // Without an older lock, everything is read again since there is a contract.
      { missing: 1n, next: created(2n), isFinal: true, cursor: { nextBlock: 11n, headBlock: 10n } },
      // Blocks that aren't final yet are read again anyway.
      { missing: 4n, next: created(5n), isFinal: false, cursor: { nextBlock: 11n, headBlock: 15n } },
    ]) {
      const other = { stream: "other", firstBlock: 0n, nextBlock: 1_000n, headBlock: 1_005n };
      await database.db.insert(chainCursors).values(other);
      const chain = new FakeChain(() => 0);
      chain.deployed = 11;
      for (let i = 0; i < 10; i++) chain.add([]);
      await new Indexer(chain, database, [streamsOf(chain)[1] as Stream]).catchUp();
      for (let id = 1n; id <= missing; id++) chain.add([created(id)]);
      chain.safe = isFinal ? chain.add([]) : 10;
      chain.add([]);
      chain.add([]);
      const forgetful = {
        ...chain.client,
        getLogs: async (query: never) =>
          ((await chain.client.getLogs(query)) as unknown as Event[]).filter(
            ({ eventName, args }) => eventName !== "LockCreated" || args.lockId !== missing,
          ),
      } as unknown as PublicClient;
      let now = 0;
      const sleep = async (ms: number) => {
        now += ms;
      };
      const reader = new LogReader([], { clients: [forgetful, chain.client], now: () => now, sleep });
      const indexer = new Indexer(chain, database, [lockStream(LOCKS, 0n, reader, blockTimes(chain.client))]);
      await indexer.catchUp();
      expect([indexer.leftOut, (await contents(database)).locks.length]).toEqual([[], Number(missing) - 1]);

      chain.add([next]);
      chain.add([]);
      await indexer.catchUp();
      expect(indexer.leftOut).toEqual([`Lock ${missing} is missing`]);
      // Whoever asks how far the index goes gets the truth.
      const cursors = await database.db.select().from(chainCursors).orderBy(asc(chainCursors.stream));
      expect(cursors).toMatchObject([{ stream: "locks", firstBlock: 11n, ...cursor }, other]);
      // The other node is asked now.
      await indexer.catchUp();
      expect(indexer.leftOut).toHaveLength(1);
      const { locks, events } = await contentsAnew(chain, [streamsOf(chain)[1] as Stream]);
      expect(await contents(database)).toMatchObject({ locks, events });
      await database.pool.query("truncate chain_cursors, locks, lock_events");
    }
  });

  it("goes on after every failure, and only trusts its rows if it knows what was stored", async () => {
    const chain = new FakeChain(randomFrom(24));
    chain.mine(60);
    chain.safe = 20;
    const { calls, stream } = watch(streamsOf(chain, 50n)[1] as Stream);
    let fail: Error | null = null;
    const failing: Stream = {
      ...stream,
      read: async (...args) => {
        const error = fail;
        fail = null;
        if (error) throw error;
        return stream.read(...args);
      },
    };
    const ending = new AbortController();
    const running = follow(failing, {
      ...{ db: database.db, client: chain.client, log, report() {}, volumeBytes: LARGE },
      ...{ signal: ending.signal, pollMs: 5, retryMs: 5 },
    });
    /** What it does after a failure, until it has read twice without storing anything. */
    const after = async (error: Error) => {
      calls.length = 0;
      fail = error;
      await vi.waitFor(() => {
        expect(fail).toBeNull();
        expect(calls.slice(-2).every((call) => call === "read 21-59")).toBe(true);
        expect(calls.length).toBeGreaterThan(1);
      });
      return calls.filter((call) => call.startsWith("store"));
    };
    await vi.waitFor(() => expect(calls.slice(-2)).toEqual(["read 21-59", "read 21-59"]));
    expect(await after(new LeftOut("Events of block 30 are missing"))).toEqual([]);
    expect(await after(new Error("the connection broke"))).toEqual(["store 21-"]);
    ending.abort();
    await running;
    const { locks, events } = await contentsAnew(chain, [streamsOf(chain)[1] as Stream]);
    expect(await contents(database)).toMatchObject({ locks, events });
  });

  it("follows the head until a contract exists, and then misses nothing", async () => {
    const chain = new FakeChain(randomFrom(99));
    chain.deployed = 40;
    const indexer = new Indexer(chain, database);
    chain.mine(20);
    chain.safe = 15;
    await indexer.catchUp();
    expect(indexer.states.get("locks")).toMatchObject({ state: "waiting", next: 21n });
    chain.mine(30);
    chain.safe = 47;
    await indexer.catchUp();
    const [cursor] = await database.db.select().from(chainCursors);
    expect(cursor).toMatchObject({ firstBlock: 21n, nextBlock: 48n });
    chain.safe = chain.blocks.length - 1;
    await indexer.catchUp();
    const { events, anchors, pools } = await contents(database);
    const all = chain.blocks.flatMap((b) => b.events);
    expect(events.length + anchors.length).toBe(all.filter((e) => e.address !== poolManager).length);
    expect(pools.length).toBeGreaterThan(0);
    expect(indexer.states.get("locks")?.state).toBe("live");
  });

  it("begins again if its contracts have been deployed again, and keeps nothing of the old ones", async () => {
    const [newLocks, newReports] = [account(700), account(800)];
    const at = (address: Address, event: Event) => ({
      ...event,
      address,
      transactionHash: keccak256(event.transactionHash),
    });
    const newStreams = (chain: FakeChain) => {
      const reader = () => new LogReader([], { clients: [chain.client] });
      const [pools] = streamsOf(chain);
      const times = blockTimes(chain.client);
      return [
        pools as Stream,
        lockStream(newLocks, 0n, reader(), times),
        anchorStream(newReports, 0n, reader(), times),
      ];
    };
    // The new contracts are there before the indexer knows their addresses, or after that.
    for (const isEarly of [true, false]) {
      const chain = new FakeChain(randomFrom(31));
      chain.mine(80);
      chain.safe = 60;
      await new Indexer(chain, database).catchUp();
      const before = await contents(database);
      for (const rows of Object.values(before)) expect(rows.length).toBeGreaterThan(5);
      const use = () => {
        for (const id of [1n, 2n]) chain.add([at(newLocks, created(id)), at(newReports, anchored(id))]);
        chain.add([at(newLocks, released(2n, 1n))]);
      };
      const first = chain.blocks.length;
      if (isEarly) use();
      else chain.deployed = first + 1;
      chain.add([]);
      await new Indexer(chain, database).catchUp();
      expect((await contents(database)).locks).toEqual(before.locks);

      if (!isEarly) {
        chain.blocks.length = first;
        await new Indexer(chain, database, newStreams(chain)).catchUp();
        expect(await contents(database)).toEqual({ ...before, locks: [], events: [], anchors: [] });
        chain.add([]);
        chain.add([]);
        use();
        chain.add([]);
      }
      const indexer = new Indexer(chain, database, newStreams(chain));
      await indexer.catchUp();
      expect(indexer.leftOut).toEqual([]);
      const { pools, locks, events, anchors } = await contents(database);
      expect(pools).toEqual(before.pools);
      expect(locks.map(({ id, released }) => [id, released])).toEqual([
        [1n, 0n],
        [2n, 1n],
      ]);
      expect([events.length, anchors.length]).toEqual([3, 2]);
      expect(await contentsAnew(chain, newStreams(chain))).toEqual({ pools, locks, events, anchors });
      const cursors = await database.db.select().from(chainCursors).orderBy(asc(chainCursors.stream));
      expect(cursors.map(({ stream, address }) => [stream, address])).toEqual([
        ["locks", newLocks],
        ["reports", newReports],
        ["v4-pools", poolManager],
      ]);
      await database.pool.query("truncate chain_cursors, v4_pools, locks, lock_events, anchors");
    }
  });

  it("goes on with a cursor that an older version wrote, which didn't say its contract", async () => {
    const chain = new FakeChain(randomFrom(32));
    chain.mine(40);
    chain.safe = 20;
    await new Indexer(chain, database).catchUp();
    await database.pool.query("update chain_cursors set address = null");
    const before = await contents(database);
    chain.safe = 30;
    const { calls, stream } = watch(streamsOf(chain, 100n, 100n)[1] as Stream);
    await new Indexer(chain, database, [stream]).catchUp();
    expect(calls[0]).toBe("read 21-30");
    expect(await contents(database)).toEqual(before);
    const [cursor] = await database.db.select().from(chainCursors).where(eq(chainCursors.stream, "locks"));
    expect(cursor?.address).toBe(LOCKS);
  });

  it("repairs wrong, missing and invented rows once somebody sets its cursors back", async () => {
    const chain = new FakeChain(randomFrom(7));
    chain.mine(150);
    chain.safe = 120;
    await new Indexer(chain, database).catchUp();
    const right = await contents(database);
    for (const rows of Object.values(right)) expect(rows.length).toBeGreaterThan(5);
    await database.pool.query(`
      update v4_pools set fee = 1 where block_number < 50;
      delete from v4_pools where block_number between 50 and 90;
      delete from lock_events where block_number between 20 and 70;
      update locks set released = 1, beneficiary = '0x', total = 5;
      delete from locks where id = 2;
      insert into locks select (jsonb_populate_record(l, '{"id": 9999}')).* from locks l where id = 1;
      delete from anchors where block_number > 40;
      insert into anchors select (jsonb_populate_record(a, jsonb_build_object('tx_hash', a.tx_hash || '0'))).*
        from anchors a`);
    // The numbers of the locks don't go on where they should, so nobody gets to see half of the truth.
    const again = new Indexer(chain, database);
    await again.catchUp();
    expect(again.leftOut).toEqual(["Lock 10000 is missing"]);

    // What docs/14 section 2 tells people to do.
    await database.pool.query("update chain_cursors set next_block = first_block");
    await new Indexer(chain, database).catchUp();
    expect(await contents(database)).toEqual(right);
  });

  it("does not store half a range when something fails", async () => {
    const chain = new FakeChain(randomFrom(5));
    chain.mine(60);
    chain.safe = 50;
    const [pools] = streamsOf(chain, 50n) as [Stream];
    const broken: Stream = {
      ...pools,
      read: async (...args) => {
        const reading = await pools.read(...args);
        return {
          ...reading,
          store: async (tx, range) => {
            await reading.store(tx, range);
            throw new Error("the connection broke");
          },
        };
      },
    };
    await expect(new Indexer(chain, database, [broken]).catchUp()).rejects.toThrow("the connection broke");
    const { db } = database;
    expect([await db.select().from(v4Pools), await db.select().from(chainCursors)]).toEqual([[], []]);
  });

  it("stores nothing while the volume is almost full, and goes on when there's room again", async () => {
    const chain = new FakeChain(randomFrom(25));
    chain.mine(60);
    chain.safe = 30;
    const { db, pool } = database;
    const { rows } = await pool.query<{ databases: string; log: string }>(
      "select pg_tablespace_size('pg_default') as databases, (select sum(size) from pg_ls_waldir()) as log",
    );
    const [databases, ownLog] = [Number(rows[0]?.databases), Number(rows[0]?.log)];
    const indexer = new Indexer(chain, database);
    // This would be enough for the databases alone.
    indexer.volumeBytes = (databases + ownLog / 2) / 0.95;
    await expect(indexer.catchUp()).rejects.toThrow("The database's volume is almost full");
    expect([await contents(database), await db.select().from(chainCursors)]).toEqual([
      { pools: [], locks: [], events: [], anchors: [] },
      [],
    ]);
    indexer.volumeBytes = LARGE;
    await indexer.catchUp();
    const before = await contents(database);
    expect(before).toEqual(await contentsAnew(chain));

    // The same for blocks that can still change. As long as nothing is new there, it isn't in the way.
    indexer.volumeBytes = databases / 0.95;
    await indexer.catchUp();
    chain.add([created(BigInt(expectedLocks(chain.blocks).length + 1))]);
    chain.add([]);
    await expect(indexer.catchUp()).rejects.toThrow("The database's volume is almost full");
    expect(await contents(database)).toEqual(before);
  });

  it("loses nothing but old offers to what docs/14 says about a database that is full of them", async () => {
    const chain = new FakeChain(randomFrom(26));
    chain.mine(200);
    // One offer that was accepted, one that still stands, and one after a release.
    const last = BigInt(expectedLocks(chain.blocks).length);
    chain.add([created(last + 1n, "a"), created(last + 2n, "a"), created(last + 3n, "a")]);
    for (let to = 3; to < 40; to++) chain.add([1n, 2n, 3n].map((n) => offered(last + n, to)));
    chain.add([released(last + 3n, 1n)]);
    chain.add([]);
    await new Indexer(chain, database).catchUp();
    const before = await contents(database);

    const text = readFileSync(new URL("../../../docs/14-OPERATIONS.md", import.meta.url), "utf8");
    const [, advice] = /\*\*`DATABASE_FULL`:\*\*.*?```sql\n(.*?)```/s.exec(text) ?? [];
    await database.pool.query(advice as string);
    const after = await contents(database);
    expect(after).toMatchObject({ locks: before.locks, pools: before.pools, anchors: before.anchors });
    const isOld = (event: (typeof before.events)[number], n: number) =>
      event.kind === "offered" &&
      before.events.slice(n + 1).some(({ lockId, kind }) => lockId === event.lockId && kind !== "released");
    expect(after.events).toEqual(before.events.filter((event, n) => !isOld(event, n)));
    expect(before.events.length - after.events.length).toBeGreaterThan(108);
    // The changing part of every lock still follows from its events.
    await database.pool.query("update chain_cursors set next_block = 200, head_block = 199");
    await new Indexer(chain, database).catchUp();
    expect((await contents(database)).locks).toEqual(before.locks);
  });

  it("shows new rows and how far they go at the same moment, or neither", async () => {
    const chain = new FakeChain(randomFrom(7));
    chain.mine(60);
    chain.safe = 20;
    const { db, pool } = database;
    const state = async () => [await db.select().from(v4Pools), await db.select().from(chainCursors)];
    const indexer = new Indexer(chain, database, [streamsOf(chain)[0] as Stream]);
    await indexer.catchUp();
    const before = await state();
    chain.mine(30);
    await pool.query("alter table chain_cursors add constraint stuck check (head_block < 70)");
    await expect(indexer.catchUp()).rejects.toThrow();
    expect(await state()).toEqual(before);
    await pool.query("alter table chain_cursors drop constraint stuck");
    await indexer.catchUp();
    expect((await state())[0]?.length).toBeGreaterThan(before[0]?.length ?? 0);
  });

  it("goes as far as before when older blocks become final, unless the chain gets shorter", async () => {
    const chain = new FakeChain(randomFrom(3));
    const indexer = new Indexer(chain, database);
    /** One round of each stream, which only reads what has become final. */
    const settle = async () => {
      for (const stream of indexer.streams) {
        const options = { db: database.db, client: chain.client, signal, report() {}, volumeBytes: LARGE };
        expect(await round(stream, options, NOTHING)).toMatchObject({ more: true, seen: { isStored: false } });
      }
      const cursors = await database.db.select().from(chainCursors);
      expect(cursors).toHaveLength(3);
      return [...new Set(cursors.map(({ nextBlock, headBlock }) => `${nextBlock} ${headBlock}`))];
    };
    // Data that takes long to reach Ethereum, so the safe block is far behind the newest one.
    chain.mine(300);
    chain.safe = 20;
    await indexer.catchUp();
    const before = await contents(database);
    chain.safe = 260;
    // The newest second of blocks isn't read yet.
    expect(await settle()).toEqual(["261 299"]);
    expect(await contents(database)).toEqual(before);

    chain.blocks.length = 290;
    chain.safe = 270;
    expect(await settle()).toEqual(["271 289"]);
    // Here the index was behind the safe block, so it now goes as far as it has just read.
    chain.mine(100);
    chain.safe = 350;
    expect(await settle()).toEqual(["351 350"]);
  });

  it("shows how far it is again if somebody sets back a cursor together with its head", async () => {
    const chain = new FakeChain(randomFrom(8));
    chain.mine(150);
    chain.safe = 120;
    await new Indexer(chain, database).catchUp();
    await database.pool.query("update chain_cursors set next_block = first_block, head_block = first_block - 1");
    const [pools] = streamsOf(chain) as [Stream];
    const heads: bigint[] = [];
    const watched: Stream = {
      ...pools,
      read: async (...args) => {
        const cursors = await database.db.select().from(chainCursors).where(eq(chainCursors.stream, pools.name));
        heads.push(...cursors.map(({ headBlock }) => headBlock));
        return pools.read(...args);
      },
    };
    await new Indexer(chain, database, [watched]).catchUp();
    expect([heads[0], heads.at(-1)]).toEqual([-1n, 120n]);
    expect(heads.length).toBeGreaterThan(4);
    for (const [i, head] of heads.entries()) if (i > 0) expect(head).toBeGreaterThan(heads[i - 1] as bigint);
  });

  it("says when it got further, and not when it last looked, so that a node that stands still is noticed", async () => {
    const chain = new FakeChain(randomFrom(4));
    const indexer = new Indexer(chain, database);
    const longAgo = new Date("2026-01-01T00:00:00Z");
    /** Which streams have a new time after they have looked again. */
    const written = async () => {
      await database.db.update(chainCursors).set({ updatedAt: longAgo });
      await indexer.catchUp();
      const cursors = await database.db.select().from(chainCursors);
      return cursors.map(({ updatedAt }) => updatedAt > longAgo);
    };
    // First they wait for their contracts, and then they read the events.
    for (const deployed of [1_000, 0]) {
      chain.deployed = deployed;
      chain.mine(30);
      await indexer.catchUp();
      expect(await written()).toEqual([false, false, false]);
      chain.mine(1);
      expect(await written()).toEqual([true, true, true]);
    }
    // The same newest block, but older ones have become final.
    chain.safe = 40;
    expect(await written()).toEqual([true, true, true]);
    expect(await written()).toEqual([false, false, false]);
  });

  it("reads everything that the status and the alarms wait for", () => {
    const contracts = { math: account(1), locks: LOCKS, reports: REPORTS };
    const { client } = new FakeChain(randomFrom(5));
    const streams = allStreams(MAINNET, contracts, client, ["http://node"]);
    expect(streams.map(({ name }) => name)).toEqual(wantedStreams(true));
  });

  it("keeps up with more new locks at once than a statement may have parameters", async () => {
    const chain = new FakeChain(() => 0);
    /** A hundred of them share a transaction. */
    const many = (count: number) =>
      Array.from({ length: count }, (_, i) => created(BigInt(i + 1), `many ${Math.floor(i / 100)}`));
    const [, stream] = streamsOf(chain, 50n) as [Stream, Stream];
    const indexer = new Indexer(chain, database, [stream]);
    const inDatabase = async () => {
      const { rows } = await database.pool.query("select count(*)::integer as n, max(id)::integer as last from locks");
      return rows[0];
    };
    // The block of the first ones is replaced by one with very many.
    for (const count of [3, 66_000]) {
      chain.blocks.length = 1;
      chain.add(many(count));
      for (let i = 0; i < 4; i++) chain.add([]);
      await indexer.catchUp();
      expect(await inDatabase()).toEqual({ n: count, last: count });
    }
  });

  it("doesn't move past blocks that a node doesn't have yet, whether they're final or not", async () => {
    for (const safe of [50, 10]) {
      const chain = new FakeChain(randomFrom(12));
      chain.mine(60);
      chain.safe = safe;
      const behind = {
        ...chain.client,
        // It knows nothing after the block 20, and answers as if nothing had happened there.
        getLogs: async (query: { fromBlock: bigint; toBlock: bigint }) => {
          const toBlock = query.toBlock < 20n ? query.toBlock : 20n;
          return query.fromBlock > toBlock ? [] : chain.client.getLogs({ ...query, toBlock } as never);
        },
        getBlock: async (query: { blockNumber?: bigint }) => {
          if ((query.blockNumber ?? 0n) > 20n) throw new Error("header not found");
          return chain.client.getBlock(query as never);
        },
      } as unknown as PublicClient;
      let now = 0;
      const sleep = async (ms: number) => {
        now += ms;
      };
      // It comes first, so it's asked first.
      const clients = [behind, chain.client];
      const reader = () => new LogReader([], { clients, startRange: 9n, now: () => now, sleep });
      const times = blockTimes(chain.client);
      const streams = [lockStream(LOCKS, 0n, reader(), times), anchorStream(REPORTS, 0n, reader(), times)];
      await new Indexer(chain, database, streams).catchUp();
      const [actual, expected] = [await contents(database), await contentsAnew(chain, streamsOf(chain).slice(1))];
      expect(expected.anchors.length).toBeGreaterThan(5);
      expect(actual).toEqual(expected);
      await database.pool.query("truncate chain_cursors, locks, lock_events, anchors");
    }
  });

  it("refuses a pool whose ID doesn't belong to its key", async () => {
    const chain = new FakeChain(randomFrom(6));
    const wrong = {
      currency0: ETH,
      currency1: account(1),
      fee: 1,
      tickSpacing: 1,
      hooks: ETH,
      sqrtPriceX96: 1n,
      tick: 0,
    };
    const event = { address: poolManager, eventName: "Initialize", transactionHash: "0x01" as Hex };
    const block = chain.blocks.at(-1) as Block;
    chain.blocks.push({ ...block, number: 1n, events: [{ ...event, args: { id: `0x${"0".repeat(64)}`, ...wrong } }] });
    chain.safe = 1;
    await expect(new Indexer(chain, database).catchUp()).rejects.toThrow("doesn't match its own key");
  });
});
