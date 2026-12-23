import { ETH, LogReader, MAINNET, v4PoolId } from "@kireal/chain";
import { anchors, chainCursors, lockEvents, locks, v4Pools } from "@kireal/db";
import { createTestDatabase, type TestDatabase } from "@kireal/db/testing";
import type { Address, Hex } from "@kireal/engine";
import type { Log } from "@kireal/service-shared/log";
import { asc } from "drizzle-orm";
import { keccak256, type PublicClient, toHex } from "viem";
import { afterEach, beforeEach, describe, expect, inject, it } from "vitest";
import { anchorStream } from "./anchors.ts";
import { blockTimes } from "./block-times.ts";
import { lockStream } from "./locks.ts";
import { round, type Stream, type StreamState } from "./stream.ts";
import { v4PoolStream } from "./v4-pools.ts";

const { signal } = new AbortController();
const log = { info() {}, warn() {}, debug() {} } as unknown as Log;
const LOCKS = `0x${"10".repeat(20)}` as Address;
const REPORTS = `0x${"20".repeat(20)}` as Address;
const { poolManager, weth } = MAINNET.uniswap;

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
  private nextLock = 1n;

  constructor(private readonly random: Random) {
    this.mine(1);
  }

  mine(count: number, carried: readonly (readonly Event[])[] = []) {
    const waiting = [...carried];
    for (let i = 0; i < count; i++) {
      const number = BigInt(this.blocks.length);
      const events: Event[] = [];
      if (number >= this.deployed) {
        while (waiting.length > 0 && this.random(2)) events.push(...(waiting.shift() as Event[]));
        for (let n = this.random(3); n > 0; n--) events.push(...this.act());
      }
      const hash = keccak256(toHex(`block ${number} ${this.count++}`));
      this.blocks.push({ number, hash, timestamp: 1_800_000_000n + number, events });
    }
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
      case 1:
        return Array.from({ length: 1 + this.random(3) }, () =>
          event(LOCKS, "LockCreated", {
            lockId: this.nextLock++,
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
            l2Block: 7n,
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

function streamsOf(chain: FakeChain, startRange = 7n): Stream[] {
  const reader = () => new LogReader([], { clients: [chain.client], startRange, maxRange: 50n });
  const times = blockTimes(chain.client);
  return [
    v4PoolStream({ ...MAINNET, poolManagerBlock: 0n }, reader()),
    lockStream(LOCKS, 0n, reader(), times),
    anchorStream(REPORTS, 0n, reader(), times),
  ];
}
class Indexer {
  private readonly seen = new Map<string, string>();
  readonly states = new Map<string, StreamState>();
  constructor(
    private readonly chain: FakeChain,
    private readonly target: TestDatabase,
    readonly streams = streamsOf(chain),
  ) {}

  /** Lets every stream run until it has nothing left to do. */
  async catchUp() {
    for (const stream of this.streams) {
      const report = (name: string, state: StreamState) => void this.states.set(name, state);
      for (let more = true; more; ) {
        const options = { db: this.target.db, client: this.chain.client, log, signal, report };
        const result = await round(stream, options, this.seen.get(stream.name) ?? "");
        this.seen.set(stream.name, result.seen);
        more = result.more;
      }
    }
  }
}
async function contents({ db }: TestDatabase) {
  return {
    pools: await db.select().from(v4Pools).orderBy(asc(v4Pools.id)),
    locks: await db.select().from(locks).orderBy(asc(locks.id)),
    events: await db.select().from(lockEvents).orderBy(asc(lockEvents.blockNumber), asc(lockEvents.logIndex)),
    anchors: await db.select().from(anchors).orderBy(asc(anchors.blockNumber), asc(anchors.logIndex)),
  };
}

describe("indexer", () => {
  it("always ends with what the chain says, through replaced blocks and slow nodes", async () => {
    for (let seed = 1; seed <= 12; seed++) {
      const random = randomFrom(seed);
      const chain = new FakeChain(random);
      const indexer = new Indexer(chain, database);
      for (let step = 0; step < 15; step++) {
        chain.mine(1 + random(12));
        if (random(2)) chain.replace(1 + random(10));
        chain.lag = random(4);
        await indexer.catchUp();
        chain.safe = Math.min(chain.safe + random(15), chain.blocks.length - 1 - chain.lag);
      }
      chain.lag = 0;
      // The newest second of blocks is left for the next round, so give it a few empty ones.
      const { events: _, ...empty } = chain.blocks.at(-1) as Block;
      const end = chain.blocks.length;
      for (let i = 0; i < 3; i++) {
        const number = BigInt(end + i);
        chain.blocks.push({ ...empty, number, hash: keccak256(toHex(`end ${number}`)), events: [] });
      }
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

      // A second database that starts from nothing has exactly the same contents.
      const fresh = await createTestDatabase(inject("databaseUrl"));
      await new Indexer(chain, fresh).catchUp();
      expect(await contents(fresh)).toEqual(actual);
      await fresh.close();
      await database.pool.query("truncate chain_cursors, v4_pools, locks, lock_events, anchors");
    }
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
    // Nothing goes on after a lock that isn't there, so nobody gets to see half of the truth.
    await expect(new Indexer(chain, database).catchUp()).rejects.toThrow("Failed query");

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
