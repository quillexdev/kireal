import type { Address } from "@kireal/engine";
import { describe, expect, it } from "vitest";
import { DEAD, ETH } from "./config.ts";
import { type KnownLocks, readExcluded } from "./excluded.ts";
import { BlockReader } from "./multicall.ts";
import { type FakeLock, FakeUniswap } from "./testing.ts";

// They have letters, because contracts and libraries write those in different cases.
const a = (digit: string) => `0x${digit.repeat(40)}` as Address;
const [TOKEN, OTHER, LOCKS, POOL, SECOND] = ["a", "b", "c", "d", "e"].map(a) as [
  Address,
  Address,
  Address,
  Address,
  Address,
];
const NOW = 1_800_000_000n;
const HOUR = 3_600n;

/** Half of these 1,000 have vested by now. */
const HALF: FakeLock = { token: TOKEN, total: 1_000n, start: NOW - HOUR, duration: 2n * HOUR };

async function read(options: {
  readonly balances?: Readonly<Record<Address, bigint>>;
  readonly locks?: readonly FakeLock[];
  readonly known?: Partial<KnownLocks> | null;
}) {
  const { balances = {}, locks = [], known = {} } = options;
  const world = new FakeUniswap();
  world.addToken(TOKEN, { supply: 1_000_000n, balances });
  world.addLocks(LOCKS, locks);
  const asked: bigint[] = [];
  world.chain.before = (_, questions) => {
    // getLock(uint256)
    for (const { data } of questions) if (data.startsWith("0xd68f4dd1")) asked.push(BigInt(`0x${data.slice(10)}`));
  };
  const result = await readExcluded(new BlockReader(world.chain.client, 3n), {
    token: TOKEN,
    timestamp: NOW,
    pools: [POOL, SECOND],
    locks: known && { contract: LOCKS, ids: [], next: 1n, ...known },
  });
  return { ...result, asked, requests: world.chain.requests };
}
const lockRow = (amount: bigint) => ({ address: LOCKS, reason: "lock", amount });

describe("the supply that nobody can sell", () => {
  it("is what was burned and what pools hold, without the places that hold nothing", async () => {
    const balances = { [ETH]: 7n, [DEAD]: 11n, [POOL]: 13n, [SECOND]: 0n, [OTHER]: 999n };
    const { rows, lockedUntil, requests } = await read({ balances, known: null });
    expect(rows).toEqual([
      { address: ETH, reason: "burn", amount: 7n },
      { address: DEAD, reason: "burn", amount: 11n },
      { address: POOL, reason: "pool", amount: 13n },
    ]);
    expect(lockedUntil).toBeNull();
    // Without the locks there is only one question for each place.
    expect(requests).toEqual([{ method: "eth_call", block: 3n, calls: 4 }]);
  });

  it("is what hasn't vested at the time of the block, whether or not the rest was released", async () => {
    const lock = (change: Partial<FakeLock>): FakeLock => ({ ...HALF, ...change });
    for (const [locks, left, until] of [
      [[HALF], 500n, NOW + HOUR],
      // 300 were already paid out. The other 200 that have vested can be sold as soon as somebody asks for them.
      [[lock({ released: 300n })], 500n, NOW + HOUR],
      // Before the cliff nothing has vested. At the cliff, everything since the start has.
      [[lock({ cliff: NOW + 1n })], 1_000n, NOW + HOUR],
      [[lock({ cliff: NOW })], 500n, NOW + HOUR],
      [[lock({ start: NOW, duration: 10n })], 1_000n, NOW + 10n],
      [[lock({ start: NOW + 5n, duration: 10n })], 1_000n, NOW + 15n],
      // What has vested is rounded down.
      [[lock({ total: 10n, start: NOW - 1n, duration: 3n })], 7n, NOW + 2n],
      // The last one to end decides, and one that has ended doesn't count.
      [[HALF, lock({ start: NOW - 1n, duration: 4n * HOUR }), HALF], 2_000n, NOW - 1n + 4n * HOUR],
      [[HALF, lock({ start: NOW - 9n * HOUR, duration: 9n * HOUR })], 500n, NOW + HOUR],
      [[lock({ start: NOW - 9n * HOUR, duration: 9n * HOUR })], 0n, null],
    ] as [FakeLock[], bigint, bigint | null][]) {
      const { rows, lockedUntil } = await read({ locks, known: { ids: locks.map((_, i) => BigInt(i + 1)), next: 9n } });
      expect(rows).toEqual(left === 0n ? [] : [lockRow(left)]);
      expect(lockedUntil).toBe(until);
    }
  });

  it("is never more than what the contract has, because some tokens can take balances away", async () => {
    // Of what it owes, 500 haven't vested. The others can be released and sold at any moment.
    const paid = { ...HALF, released: 300n };
    for (const [lock, balance, left] of [
      [HALF, 1_000n, 500n],
      [HALF, 5_000n, 500n],
      [HALF, 999n, 499n],
      [HALF, 501n, 1n],
      [HALF, 500n, 0n],
      [HALF, 1n, 0n],
      [HALF, 0n, 0n],
      [paid, 700n, 500n],
      [paid, 699n, 499n],
      [paid, 201n, 1n],
      [paid, 200n, 0n],
    ] as const) {
      const { rows, lockedUntil, requests } = await read({ balances: { [LOCKS]: balance }, locks: [lock] });
      expect(rows, `${balance} left`).toEqual(left === 0n ? [] : [lockRow(left)]);
      expect(lockedUntil, `${balance} left`).toBe(left === 0n ? null : NOW + HOUR);
      expect(new Set(requests.map(({ block }) => block))).toEqual(new Set([3n]));
    }
  });

  it("comes from all locks of the token together if the contract has less than it owes", async () => {
    const [early, late] = [HALF, { ...HALF, total: 90n, start: NOW + 5n }];
    // It owes 1,090, and 500 of them are due. Whatever is missing comes off the other 590.
    const locks = [early, { ...HALF, token: OTHER }, late];
    for (const [missing, left] of [
      [0n, 590n],
      [1n, 589n],
      [589n, 1n],
      [590n, 0n],
      [1_090n, 0n],
    ] as const) {
      const { rows } = await read({ balances: { [LOCKS]: 1_090n - missing }, locks });
      expect(rows, `${missing} missing`).toEqual(left === 0n ? [] : [lockRow(left)]);
    }
  });

  it("includes a lock that is too new for the index, and not those of other tokens", async () => {
    const locks = [HALF, { ...HALF, token: OTHER }, { ...HALF, total: 40n }, { ...HALF, token: OTHER }];
    const first = await read({ locks, known: { ids: [1n], next: 2n } });
    expect(first.rows).toEqual([lockRow(520n)]);
    expect(first.asked).toEqual([1n, 2n, 3n, 4n]);
    // An empty index works too, and nothing counts twice if the index is a bit ahead of its own mark.
    expect((await read({ locks, known: { ids: [], next: 1n } })).rows).toEqual([lockRow(520n)]);
    const twice = await read({ locks, known: { ids: [1n, 3n], next: 3n } });
    expect(twice.rows).toEqual([lockRow(520n)]);
    expect(twice.asked).toEqual([1n, 3n, 4n]);
    // With a complete index, only the token's own locks are read.
    expect((await read({ locks, known: { ids: [1n, 3n], next: 5n } })).asked).toEqual([1n, 3n]);
  });

  it("leaves out a lock that doesn't exist yet at this block", async () => {
    const { rows, asked } = await read({ locks: [HALF], known: { ids: [1n, 2n, 7n], next: 8n } });
    expect(rows).toEqual([lockRow(500n)]);
    expect(asked).toEqual([1n]);
  });

  it("is never guessed when the locks don't add up to what the contract holds", async () => {
    const locks = [HALF, { ...HALF, total: 40n, released: 1n }, HALF];
    const wrong = (here: bigint, there: bigint) => ({
      code: "INTERNAL",
      detail: { lockedHere: String(here), lockedThere: String(there) },
    });
    // The index lost the second lock, or it has one that belongs to another token.
    const known = { ids: [1n, 3n], next: 4n };
    await expect(read({ locks, known })).rejects.toMatchObject(wrong(2_000n, 2_039n));
    // Or it has one of them twice.
    const twice = { ids: [1n, 1n], next: 2n };
    await expect(read({ locks: [HALF], known: twice })).rejects.toMatchObject(wrong(2_000n, 1_000n));
    const foreign = [HALF, { ...HALF, token: OTHER }];
    expect((await read({ locks: foreign, known: { ids: [1n, 2n], next: 3n } })).rows).toEqual([lockRow(500n)]);
  });

  it("doesn't read any lock for a token that has none", async () => {
    const locks = Array.from({ length: 50 }, () => ({ ...HALF, token: OTHER }));
    const { rows, asked, lockedUntil } = await read({ locks, known: { ids: [], next: 1n } });
    expect([rows, asked, lockedUntil]).toEqual([[], [], null]);
    // Everything was released, so the contract holds nothing for this token any more.
    const done = { ...HALF, start: 0n, duration: 1n, released: 1_000n };
    expect((await read({ locks: [done], known: { ids: [1n], next: 2n } })).asked).toEqual([]);
  });

  it("is still quick for a token with many locks", async () => {
    const locks = Array.from({ length: 2_000 }, (_, i) => ({ ...HALF, total: BigInt(2 * i) }));
    const { rows, requests } = await read({ locks, known: { ids: locks.map((_, i) => BigInt(i + 1)), next: 2_001n } });
    expect(rows).toEqual([lockRow(1_999_000n)]);
    // One for the balances, two for the contract's own numbers, and one for every 500 locks.
    expect(requests).toHaveLength(7);
  });
});
