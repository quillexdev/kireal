import { nodeError } from "@kireal/chain/testing";
import { lockEvents, locks, settings, tokens } from "@kireal/db";
import { createTestDatabase, type TestDatabase } from "@kireal/db/testing";
import type { Address } from "@kireal/engine";
import { afterAll, afterEach, beforeAll, describe, expect, inject, it } from "vitest";
import type { z } from "zod";
import { type Lock, lockDetail, lockSchema, pageOf } from "./schemas.ts";
import {
  type App,
  address,
  BAD_REQUEST,
  erc20,
  hash,
  lockRow,
  NOW,
  read,
  refusal,
  send,
  TOKEN,
  testApi,
  upper,
} from "./testing.ts";

let database: TestDatabase;
beforeAll(async () => {
  database = await createTestDatabase(inject("databaseUrl"));
});
afterAll(() => database.close());
afterEach(async () => {
  for (const table of [locks, lockEvents, tokens, settings]) await database.db.delete(table);
});

const put = (...rows: readonly ReturnType<typeof lockRow>[]) => database.db.insert(locks).values([...rows]);
const page = pageOf(lockSchema);
const list = (app: App, query = ""): Promise<z.infer<typeof page>> => read(app, `/v1/locks?${query}`, page);
const ids = async (app: App, query = "") => (await list(app, query)).items.map(({ id }) => Number(id));
const DAY = 86_400;
const MISSING = { status: 404, code: "LOCK_NOT_FOUND", message: "This lock doesn't exist." };

describe("a lock", () => {
  it("is shown as it is in the contract, with its token", async () => {
    const { app } = testApi(database.db);
    const [creator, beneficiary] = [`0x${"ab".repeat(20)}`, `0x${"cd".repeat(20)}`] as [Address, Address];
    const total = 2n ** 255n;
    await put(
      lockRow(7, {
        creator,
        beneficiary,
        pendingBeneficiary: address(9),
        total,
        released: 3n,
        startAt: NOW - 100,
        cliffAt: NOW - 50,
        duration: 400,
        transferable: true,
        createdTx: hash(0xabc),
        createdAt: new Date((NOW - 1_000) * 1000),
      }),
    );
    const lock: Lock = {
      id: "7",
      token: { address: TOKEN, symbol: null, name: null, decimals: null },
      creator,
      beneficiary,
      pendingBeneficiary: address(9),
      total: String(total),
      released: "3",
      vested: String(total / 4n),
      start: NOW - 100,
      cliff: NOW - 50,
      duration: 400,
      end: NOW + 300,
      transferable: true,
      createdAt: NOW - 1_000,
      createdTx: hash(0xabc),
      asOf: NOW,
    };
    expect(await list(app)).toEqual({ items: [lock], nextCursor: null });
    // Nobody has read this token yet, and it has no contract any more.
    expect(await read(app, "/v1/locks/7", lockDetail)).toEqual({ ...lock, events: [], eventCount: 0 });

    await database.db.insert(tokens).values({ address: TOKEN, symbol: "SEVEN", name: "Seven", decimals: 9 });
    const token = { address: TOKEN, symbol: "SEVEN", name: "Seven", decimals: 9 };
    expect((await list(app)).items[0]?.token).toEqual(token);
    expect((await read(app, "/v1/locks/7", lockDetail)).token).toEqual(token);
    expect((await send(app, "/v1/locks")).headers.get("Cache-Control")).toBe("public, max-age=10");
    expect((await send(app, "/v1/locks/7")).headers.get("Cache-Control")).toBe("public, max-age=3");
  });

  it("vests with the time of the newest block, not with that of this computer", async () => {
    const start = Date.UTC(2031, 0, 1) / 1000;
    await put(
      lockRow(1, { startAt: start, cliffAt: start + DAY / 2, duration: DAY, total: 1_000n }),
      lockRow(2, { startAt: start, duration: 3 * DAY, total: 10n }),
      lockRow(3, { startAt: start + DAY / 2, cliffAt: start + DAY, duration: DAY / 2, total: 7n }),
    );
    const vestedAt = async (time: number) => {
      const { app, chain } = testApi(database.db);
      chain.timestamp = BigInt(time);
      const { items } = await list(app);
      const alone = await read(app, "/v1/locks/1", lockDetail);
      expect(alone).toMatchObject(items.find(({ id }) => id === "1") as Lock);
      expect(items.map(({ asOf }) => asOf)).toEqual([time, time, time]);
      return items.toReversed().map(({ vested }) => vested);
    };
    expect(await vestedAt(start - 1)).toEqual(["0", "0", "0"]);
    expect(await vestedAt(start + DAY / 2 - 1)).toEqual(["0", "1", "0"]);
    expect(await vestedAt(start + DAY / 2)).toEqual(["500", "1", "0"]);
    expect(await vestedAt(start + DAY - 1)).toEqual(["999", "3", "0"]);
    expect(await vestedAt(start + DAY)).toEqual(["1000", "3", "7"]);
    expect(await vestedAt(start + 9 * DAY)).toEqual(["1000", "10", "7"]);
  });

  it("stays readable while the node is in trouble", async () => {
    const { app, chain } = testApi(database.db);
    await put(lockRow(1));
    await list(app);
    chain.contracts.set(TOKEN, erc20("SEVEN", "Seven"));
    chain.before = () => {
      throw nodeError(429, "Too Many Requests");
    };
    const nameless = { address: TOKEN, symbol: null, name: null, decimals: null };
    expect(await read(app, "/v1/locks/1", lockDetail)).toMatchObject({ id: "1", token: nameless });
    chain.before = () => {};
    expect((await read(app, "/v1/locks/1", lockDetail)).token).toMatchObject({ symbol: "SEVEN", decimals: 18 });
  });

  it("has its newest hundred events, and says how many there are", async () => {
    const { app } = testApi(database.db);
    await put(lockRow(5), lockRow(6));
    const event = (
      n: number,
      changes: Partial<typeof lockEvents.$inferInsert> = {},
    ): typeof lockEvents.$inferInsert => ({
      txHash: hash(1_000 - n),
      logIndex: 0,
      lockId: 5n,
      kind: "released",
      account: address(0xb),
      amount: BigInt(n),
      blockNumber: BigInt(n),
      blockTime: new Date((NOW + n) * 1000 + 999),
      ...changes,
    });
    const shown = ({ kind, account, amount, txHash, blockTime }: typeof lockEvents.$inferInsert) => ({
      kind,
      account,
      amount: amount === null || amount === undefined ? null : String(amount),
      tx: txHash,
      at: Math.floor(blockTime.getTime() / 1000),
    });
    // Two of one transaction, then a transfer in two steps, and one of another lock.
    const first = event(1, { kind: "created", amount: 2n ** 255n });
    const second = event(1, { logIndex: 10 });
    const offer = event(2, { kind: "offered", account: address(9), amount: null });
    const transfer = event(3, { kind: "transferred", account: address(9), amount: null });
    const other = event(4, { lockId: 6n });
    await database.db.insert(lockEvents).values([second, other, transfer, first, offer]);
    expect(await read(app, "/v1/locks/5", lockDetail)).toMatchObject({
      events: [transfer, offer, second, first].map(shown),
      eventCount: 4,
    });
    const many = Array.from({ length: 150 }, (_, i) => event(i + 10));
    await database.db.insert(lockEvents).values(many);
    expect(await read(app, "/v1/locks/5", lockDetail)).toMatchObject({
      events: many.slice(-100).toReversed().map(shown),
      eventCount: 154,
    });
    expect((await read(app, "/v1/locks/6", lockDetail)).events).toEqual([shown(other)]);
    // Somebody offers the same lock again and again.
    for (const [count, shown] of [
      [9_845, 9_999],
      [1, 10_000],
      [1, 10_000],
    ]) {
      await database.pool.query(`
        insert into lock_events select '0x' || encode(sha256(gen_random_uuid()::text::bytea), 'hex'), 0, 5, 'offered',
          '${address(9)}', null, 1000, now() from generate_series(1, ${count})`);
      expect((await read(app, "/v1/locks/5", lockDetail)).eventCount).toBe(shown);
    }
  });

  it("isn't there, whatever number somebody asks for", async () => {
    const { app } = testApi(database.db);
    const largest = 999_999_999_999_999_999n;
    await put(lockRow(1), lockRow(0, { id: largest }));
    expect((await read(app, `/v1/locks/${largest}`, lockDetail)).id).toBe(String(largest));
    for (const id of ["0", "2", "01", "00", `${2n ** 63n}`, `1${"0".repeat(18)}`, `${2n ** 256n - 1n}`]) {
      expect(await refusal(send(app, `/v1/locks/${id}`)), id).toEqual(MISSING);
    }
    for (const id of ["-1", "1.0", "1e3", "0x1", "one", "%201", "9".repeat(79)]) {
      expect(await refusal(send(app, `/v1/locks/${id}`)), id).toEqual(BAD_REQUEST);
    }
  });
});

describe("the list of locks", () => {
  it("can be about a token, a creator or a beneficiary", async () => {
    const { app } = testApi(database.db);
    const [ann, bob, cat] = [`0x${"aa".repeat(20)}`, `0x${"bb".repeat(20)}`, address(0xcc)] as [
      Address,
      Address,
      Address,
    ];
    const OTHER = address(0x99);
    await put(
      lockRow(1, { creator: ann, beneficiary: bob }),
      lockRow(2, { creator: ann, beneficiary: cat, token: OTHER }),
      lockRow(3, { creator: bob, beneficiary: ann, pendingBeneficiary: bob }),
      lockRow(4, { creator: cat, beneficiary: cat, pendingBeneficiary: ann, token: OTHER }),
    );
    expect(await ids(app)).toEqual([4, 3, 2, 1]);
    expect(await ids(app, `token=${OTHER}`)).toEqual([4, 2]);
    expect(await ids(app, `creator=${ann}`)).toEqual([2, 1]);
    // Whoever a lock has been offered to has to find it, to accept it.
    expect(await ids(app, `beneficiary=${bob}`)).toEqual([3, 1]);
    expect(await ids(app, `beneficiary=${upper(ann)}`)).toEqual([4, 3]);
    expect(await ids(app, `beneficiary=${cat}&token=${OTHER}&creator=${ann}`)).toEqual([2]);
    expect(await ids(app, `beneficiary=${bob}&token=${OTHER}`)).toEqual([]);
    expect(await ids(app, `creator=${address(1)}`)).toEqual([]);
    for (const query of ["token=0x12", "creator=me", "beneficiary=", `token=${OTHER}&token=${TOKEN}`]) {
      expect(await refusal(send(app, `/v1/locks?${query}`)), query).toEqual(BAD_REQUEST);
    }
  });

  it("leaves out Kireal's own test locks, except for the people in them", async () => {
    const [tester, somebody] = [address(0xaa), address(0xbb)];
    await put(
      lockRow(1, { creator: somebody }),
      lockRow(2, { creator: tester, beneficiary: tester }),
      lockRow(3, { creator: tester, beneficiary: somebody }),
      lockRow(4, { creator: somebody }),
    );
    // Settings are written by hand too, where a number may end up as text.
    await database.db.insert(settings).values({ key: "hidden_locks", value: [2, "3", 77] });
    const { app } = testApi(database.db);
    expect(await ids(app)).toEqual([4, 1]);
    expect(await ids(app, `token=${TOKEN}`)).toEqual([4, 1]);
    expect(await ids(app, `creator=${tester}`)).toEqual([3, 2]);
    expect(await ids(app, `beneficiary=${somebody}`)).toEqual([3]);
    expect((await read(app, "/v1/locks/2", lockDetail)).id).toBe("2");
    // They don't leave holes in the pages either.
    const first = await list(app, "limit=1");
    expect([first.items.map(({ id }) => id), first.nextCursor]).toEqual([["4"], "4"]);
    const second = await list(app, `limit=1&cursor=${first.nextCursor}`);
    expect([second.items.map(({ id }) => id), second.nextCursor]).toEqual([["1"], null]);
  });

  it("has no gaps and no repeats, however many new locks there are", async () => {
    const { app } = testApi(database.db);
    await put(...Array.from({ length: 105 }, (_, i) => lockRow(3 * i + 1)));
    const wanted = Array.from({ length: 105 }, (_, i) => 3 * i + 1).toReversed();
    for (const limit of [1, 10, 35, 100]) {
      const seen: number[] = [];
      let cursor: string | null = "";
      while (cursor !== null) {
        const next = await list(app, `limit=${limit}${cursor && `&cursor=${cursor}`}`);
        expect(next.items.length).toBe(Math.min(limit, wanted.length - seen.length));
        seen.push(...next.items.map(({ id }) => Number(id)));
        cursor = next.nextCursor;
        if (seen.length === limit) await put(lockRow(10_000 + limit));
      }
      expect(seen).toEqual(wanted);
      wanted.unshift(10_000 + limit);
    }
  });

  it("has 25 locks in a page, or as many as asked for", async () => {
    const { app } = testApi(database.db);
    await put(...Array.from({ length: 101 }, (_, i) => lockRow(i + 1)));
    expect(await ids(app)).toHaveLength(25);
    expect([(await ids(app, "limit=1")).length, (await ids(app, "limit=100")).length]).toEqual([1, 100]);
    for (const limit of ["0", "101", "-5", "all", ""]) {
      expect(await refusal(send(app, `/v1/locks?limit=${limit}`)), limit).toEqual(BAD_REQUEST);
    }
    expect(await ids(app, `cursor=${"9".repeat(18)}&limit=2`)).toEqual([101, 100]);
    expect(await list(app, "cursor=1")).toEqual({ items: [], nextCursor: null });
    for (const cursor of ["0", "01", "-1", "1.5", "last", "", "9".repeat(19), "1%20or%201"]) {
      expect(await refusal(send(app, `/v1/locks?cursor=${cursor}`)), cursor).toEqual(BAD_REQUEST);
    }
  });
});
