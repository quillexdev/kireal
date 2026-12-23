import { ETH, erc20Abi, isNodeTrouble } from "@kireal/chain";
import { burnGas, contract, type FakeContract, nodeError, Revert, useGas } from "@kireal/chain/testing";
import { alarmMessages, chainCursors, lockEvents, locks, opsRuns } from "@kireal/db";
import { createTestDatabase, type TestDatabase } from "@kireal/db/testing";
import type { Address, Hex } from "@kireal/engine";
import { locksAbi } from "@kireal/engine/abi";
import { jsonValue } from "@kireal/service-shared/json";
import { eq, sql } from "drizzle-orm";
import { getAddress, pad, toHex } from "viem";
import { afterEach, beforeEach, describe, expect, inject, it } from "vitest";
import { lockAudit, shortTokens } from "./lock-audit.ts";
import { LOCKS, type TestContext, testContext, testWebhook } from "./testing.ts";

const START = 1_800_000_000;
/** The block that the indexer has read last. The chain is at block 1,000. */
const BLOCK = 990n;
const account = (n: number) => `0x${n.toString(16).padStart(40, "0")}` as Address;
const TOKEN = account(0xa1);
const OTHER = account(0xa2);

type Row = typeof locks.$inferInsert;
/** A lock of 1,000 tokens that has paid 300, and that is offered to somebody else. */
const lock = (id: number, changes: Partial<Row> = {}): Row => ({
  id: BigInt(id),
  token: TOKEN,
  creator: account(0xc1),
  beneficiary: account(0xb1),
  pendingBeneficiary: account(0xb2),
  total: 1_000n,
  released: 300n,
  startAt: START,
  cliffAt: START + 3_600,
  duration: 86_400,
  transferable: true,
  createdTx: toHex(id, { size: 32 }),
  createdBlock: BigInt(id),
  createdAt: new Date(START * 1_000),
  ...changes,
});

let database: TestDatabase;
let test: TestContext;
beforeEach(async () => {
  database = await createTestDatabase(inject("databaseUrl"));
  test = testContext(database);
});
afterEach(async () => {
  test.close();
  await database.close();
});

const audit = (options: Parameters<typeof lockAudit>[1] = {}) => lockAudit(test.context, { pauseMs: 5, ...options });
/** What the scheduler does: every result is kept, and the next audit can read it. Says how many alarms there were. */
async function auditAndKeep(options: Parameters<typeof lockAudit>[1] = {}): Promise<[boolean, number]> {
  const { passed, summary } = await audit(options);
  const run = { command: "lock-audit", commit: "c".repeat(40), passed, summary: jsonValue(summary) };
  await database.db.insert(opsRuns).values(run);
  const [alarm] = await test.raised();
  return [passed, alarm?.times ?? 0];
}
/** What a summary says about all tokens in trouble. */
const inTrouble = (count: number) => ({ count, hash: expect.stringMatching(/^[0-9a-f]{64}$/) });
/** What these locks still have to pay, by token. */
function debtsOf(all: readonly Row[]): Map<string, bigint> {
  const debts = new Map<string, bigint>();
  for (const { token, total, released = 0n } of all) debts.set(token, (debts.get(token) ?? 0n) + total - released);
  return debts;
}

/** KirealLocks with these locks. The addresses have capital letters, as they come out of a real answer. */
const locksWith = (all: readonly Row[], changes: Parameters<typeof contract>[1] = {}): FakeContract => {
  const byId = new Map(all.map((row) => [row.id, row]));
  const debts = debtsOf(all);
  const find = (id: bigint) => {
    const row = byId.get(id);
    if (!row) throw new Revert();
    return row;
  };
  return contract(locksAbi, {
    lockCount: () => BigInt(all.length),
    getLock: (id: bigint) => {
      const { token, creator, beneficiary, startAt, cliffAt, duration, total, released, transferable } = find(id);
      return {
        token: getAddress(token),
        start: BigInt(startAt),
        beneficiary: getAddress(beneficiary),
        cliff: BigInt(cliffAt),
        creator: getAddress(creator),
        duration: BigInt(duration),
        transferable,
        total,
        released: released ?? 0n,
      };
    },
    pendingBeneficiary: (id: bigint) => getAddress(find(id).pendingBeneficiary ?? ETH),
    lockedOf: (token: Address) => debts.get(token.toLowerCase()) ?? 0n,
    ...changes,
  });
};
const tokenWith = (balance: bigint) => contract(erc20Abi, { balanceOf: () => balance });

/** What the contract has, with tokens that keep what they owe. */
function deploy(all: readonly Row[]): void {
  const { contracts } = test.chain;
  contracts.set(LOCKS, locksWith(all));
  for (const [token, debt] of debtsOf(all)) contracts.set(token as Address, tokenWith(debt));
}
/** What the indexer has stored. */
async function store(all: readonly Row[], block = BLOCK): Promise<void> {
  for (let i = 0; i < all.length; i += 1_000) await database.db.insert(locks).values(all.slice(i, i + 1_000));
  await moveTo(block);
}
async function moveTo(block: bigint): Promise<void> {
  await database.db
    .insert(chainCursors)
    .values({ stream: "locks", firstBlock: 0n, nextBlock: 900n, headBlock: block })
    .onConflictDoUpdate({ target: chainCursors.stream, set: { headBlock: block } });
}
/** Lets the indexer go on a moment after the audit has begun. */
function moveSoonTo(block: bigint): void {
  const { chain } = test;
  chain.before = () => {
    chain.before = () => {};
    setTimeout(() => void moveTo(block), 50);
  };
}
const blocks = () => [...new Set(test.chain.requests.map(({ block }) => block))];

describe("the lock audit", () => {
  it("passes if every row says what the contract says at the indexer's block", async () => {
    const all = [
      lock(1),
      lock(2, { token: OTHER, pendingBeneficiary: null, released: 0n, transferable: false }),
      lock(3, { released: 1_000n }),
      lock(4, { total: 2n ** 256n - 5_000n, beneficiary: account(0xabcdef) }),
    ];
    await store(all);
    deploy(all);
    expect(await audit()).toEqual({
      passed: true,
      summary: { block: BLOCK, locks: 4, tokens: 2, differences: {}, examples: [], troubled: [], all: inTrouble(0) },
    });
    expect(blocks()).toEqual([BLOCK]);
    expect(await test.raised()).toEqual([]);
    expect(test.lines).toEqual([]);
  });

  it("has nothing to do without locks, and before there is a contract", async () => {
    await moveTo(BLOCK);
    const nothing = {
      ...{ block: BLOCK, locks: 0, tokens: 0 },
      ...{ differences: {}, examples: [], troubled: [], all: inTrouble(0) },
    };
    expect(await audit()).toEqual({ passed: true, summary: nothing });
    deploy([]);
    expect(await audit()).toEqual({ passed: true, summary: nothing });
  });

  it("finds every field that differs", async () => {
    const real = lock(1);
    const wrong: Partial<Row> = {
      token: OTHER,
      creator: account(0xc2),
      beneficiary: account(0xb3),
      pendingBeneficiary: null,
      total: 1_001n,
      released: 299n,
      startAt: START + 1,
      cliffAt: START + 3_601,
      duration: 86_401,
      transferable: false,
    };
    deploy([real]);
    test.chain.contracts.set(OTHER, tokenWith(10n ** 30n));
    for (const [field, value] of Object.entries(wrong)) {
      await database.db.delete(locks);
      await store([{ ...real, [field]: value }]);
      const { passed, summary } = await audit();
      expect([field, passed, summary.differences]).toEqual([field, false, expect.objectContaining({ wrongRows: 1 })]);
      const said = `lock 1: ${field} is ${value} in the table and ${real[field as keyof Row]} in the contract`;
      expect(summary.examples).toContain(said);
    }
  });

  it("finds locks that only one side has", async () => {
    const all = [1, 2, 3, 4].map((id) => lock(id));
    deploy(all.slice(0, 3));
    await store([lock(0), ...all.slice(1), lock(5)]);
    const { passed, summary } = await audit();
    expect(passed).toBe(false);
    expect(summary).toMatchObject({
      locks: 3,
      // The table is missing one lock and has three others, so its sum can't be the contract's.
      differences: { missingRows: 1, extraRows: 3, wrongSums: 1 },
      examples: expect.arrayContaining([
        "lock 1 is in the contract, but not in the table",
        "lock 0 is in the table, but not in the contract",
      ]),
    });
    expect(await test.raised()).toMatchObject([
      { name: "LOCK_DRIFT", times: 1, detail: { block: "990", missingRows: 1, extraRows: 3 } },
    ]);
    // Nobody could have made locks without a contract.
    test.chain.contracts.delete(LOCKS);
    expect((await audit()).summary).toMatchObject({ locks: 0, differences: { extraRows: 5 } });
  });

  it("compares what the contract owes with the rows, and with what it has", async () => {
    const all = [lock(1), lock(2), lock(3, { token: OTHER })];
    await store(all);
    deploy(all);
    // More than it owes is fine: anybody can send tokens there.
    test.chain.contracts.set(TOKEN, tokenWith(1_401n));
    expect((await audit()).passed).toBe(true);

    test.chain.contracts.set(TOKEN, tokenWith(1_399n));
    expect(await audit()).toMatchObject({
      passed: true,
      summary: {
        differences: { shortTokens: 1 },
        examples: [`the contract has 1399 of ${TOKEN}, and owes 1400`],
        troubled: [TOKEN],
      },
    });
    expect((await test.raised()).map(({ name }) => name)).toEqual(["LOCK_DRIFT"]);

    deploy(all);
    test.chain.contracts.set(OTHER, tokenWith(1_000n));
    for (const owed of [699n, 701n]) {
      const lockedOf = (token: Address) => (token.toLowerCase() === OTHER ? owed : 1_400n);
      test.chain.contracts.set(LOCKS, locksWith(all, { lockedOf }));
      expect(await audit()).toMatchObject({
        passed: false,
        summary: {
          differences: { wrongSums: 1 },
          examples: [`the contract owes ${owed} of ${OTHER}, and the table says 700`],
        },
      });
    }
  });

  it("doesn't ask a token of which nothing is owed any more", async () => {
    const all = [lock(1, { released: 1_000n })];
    await store(all);
    deploy(all);
    test.chain.contracts.set(TOKEN, () => {
      throw new Error("Nobody may ask this token");
    });
    expect((await audit()).passed).toBe(true);
  });
});

describe("a hostile token", () => {
  const word = (value: bigint) => pad(toHex(value), { size: 32 });
  /** What such a token does when it's asked for a balance. */
  const TRICKS: Readonly<Record<string, FakeContract | null>> = {
    refuses: () => {
      throw new Revert("0xdeadbeef");
    },
    "burns all gas": () => burnGas(),
    "answers with nothing": () => "0x",
    "answers with too little": () => word(700n).slice(0, 64) as Hex,
    "refuses with megabytes": () => {
      throw new Revert(`0x${"ff".repeat(2_000_000)}`);
    },
    "isn't there any more": null,
  };

  it.each(Object.keys(TRICKS))("that %s is a difference of its own, and hides no other one", async (trick) => {
    const all = Array.from({ length: 20 }, (_, i) => lock(i + 1, { token: account(0xa00 + i) }));
    await store(all);
    deploy(all);
    const { contracts } = test.chain;
    const work = TRICKS[trick];
    if (work) contracts.set(account(0xa03), work);
    else contracts.delete(account(0xa03));
    contracts.set(account(0xa09), tokenWith(699n));
    expect(await audit()).toEqual({
      passed: true,
      summary: {
        block: BLOCK,
        locks: 20,
        tokens: 20,
        differences: { unreadableTokens: 1, shortTokens: 1 },
        examples: [
          `${account(0xa03)} doesn't say how much of it the contract has`,
          `the contract has 699 of ${account(0xa09)}, and owes 700`,
        ],
        troubled: [account(0xa03), account(0xa09)],
        all: inTrouble(2),
      },
    });
  });

  it("raises one alarm, and another one only when there is something new", async () => {
    const all = [lock(1), lock(2, { token: OTHER })];
    await store(all);
    deploy(all);
    expect(await auditAndKeep()).toEqual([true, 0]);
    test.chain.contracts.set(TOKEN, tokenWith(1n));
    expect(await auditAndKeep()).toEqual([true, 1]);
    const asked = test.chain.requests.length;
    expect(await auditAndKeep()).toEqual([true, 1]);
    // It's known, so nothing is compared twice either.
    expect(test.chain.requests.length - asked).toBeLessThan(asked);
    test.chain.contracts.set(OTHER, tokenWith(1n));
    expect(await auditAndKeep()).toEqual([true, 2]);
    // Wrong records are never old news.
    await database.db.update(locks).set({ released: 1n }).where(eq(locks.id, 2n));
    expect(await auditAndKeep()).toEqual([false, 3]);
    expect(await auditAndKeep()).toEqual([false, 4]);
  });

  it("isn't news every time that it comes back, but it is after a day without trouble", async () => {
    const all = [lock(1), lock(2, { token: OTHER })];
    await store(all);
    const [fine, short] = [tokenWith(700n), tokenWith(1n)];
    deploy(all);
    // This one is in trouble all the time, so there is always something to remember.
    test.chain.contracts.set(OTHER, short);
    expect(await auditAndKeep()).toEqual([true, 1]);
    for (const [times, token] of [
      [2, short],
      [2, fine],
      [2, short],
      ...Array.from({ length: 23 }, () => [2, fine] as const),
      [2, short],
      ...Array.from({ length: 24 }, () => [2, fine] as const),
      [3, short],
    ] as const) {
      test.chain.contracts.set(TOKEN, token);
      expect(await auditAndKeep()).toEqual([true, times]);
    }
  });

  it("stays new until people have a message about it", async () => {
    const webhook = await testWebhook();
    test.close();
    test = testContext(database, { ALERT_WEBHOOK_URL: webhook.url });
    try {
      const all = [lock(1), lock(2, { token: OTHER })];
      await store(all);
      deploy(all);
      test.chain.contracts.set(TOKEN, tokenWith(1n));
      webhook.status = 500;
      expect(await auditAndKeep()).toEqual([true, 1]);
      expect(await auditAndKeep()).toEqual([true, 2]);
      webhook.status = 204;
      expect(await auditAndKeep()).toEqual([true, 3]);
      expect(await auditAndKeep()).toEqual([true, 3]);
      expect(webhook.messages).toHaveLength(3);
      // The last message is only a moment old, but it was about something else.
      test.chain.contracts.set(OTHER, tokenWith(1n));
      expect(await auditAndKeep()).toEqual([true, 4]);
      expect(await auditAndKeep()).toEqual([true, 4]);
      expect(webhook.messages).toHaveLength(4);
      expect(webhook.messages.at(-1)).toContain(`the contract has 1 of ${OTHER}, and owes 700`);
    } finally {
      webhook.close();
    }
  });

  it("is news even if hundreds of others are in trouble already", async () => {
    const all = Array.from({ length: 260 }, (_, i) => lock(i + 1, { token: account(0xa000 + i) }));
    await store(all);
    deploy(all);
    const isShort = (i: number) => test.chain.contracts.set(account(0xa000 + i), tokenWith(1n));
    for (let i = 0; i < 250; i++) isShort(i);
    expect(await auditAndKeep()).toEqual([true, 1]);
    expect(await auditAndKeep()).toEqual([true, 1]);
    const { summary } = await audit();
    expect(summary).toMatchObject({ differences: { shortTokens: 250 }, all: inTrouble(250) });
    expect(summary.troubled).toEqual(all.slice(0, 200).map(({ token }) => token));
    // This one comes after the first two hundred, so nobody has kept its name.
    isShort(255);
    expect(await auditAndKeep()).toEqual([true, 2]);
    expect(await auditAndKeep()).toEqual([true, 2]);
  });

  it("may need a lot of gas, or say more than it should", async () => {
    const all = [lock(1), lock(2, { token: OTHER })];
    await store(all);
    deploy(all);
    test.chain.contracts.set(TOKEN, () => {
      useGas(3_000_000);
      return word(700n);
    });
    test.chain.contracts.set(OTHER, () => `${word(700n)}${"ab".repeat(500_000)}`);
    expect(await audit()).toMatchObject({ passed: true, summary: { differences: {} } });
  });

  it("never gets more than five million gas, next to others or alone", async () => {
    const given = new Set<number>();
    let requests = 0;
    test.chain.before = (_, questions) => {
      const balances = questions.filter(({ data }) => data.startsWith("0x70a08231"));
      for (const { limit } of balances) given.add(limit);
      if (balances.length > 0) requests++;
    };
    const all = Array.from({ length: 300 }, (_, i) => lock(i + 1, { token: account(0xa000 + i) }));
    await store(all);
    deploy(all);
    expect((await audit()).summary.differences).toEqual({});
    expect([[...given], requests]).toEqual([[180_000], 2]);
    // One of them would need a little more, and another one makes every request fail that it's in.
    const contracts = [...Array(20).keys()].map((i) => account(0xa000 + i));
    for (const token of contracts) test.chain.contracts.set(token, () => burnGas());
    test.chain.contracts.set(account(0xa003), () => {
      useGas(5_100_000);
      return word(700n);
    });
    test.chain.contracts.set(account(0xa004), () => {
      throw new Revert(`0x${"ff".repeat(2_000_000)}`);
    });
    expect((await audit()).summary.differences).toEqual({ unreadableTokens: 20 });
    expect(Math.max(...given)).toBe(5_000_000);
    const tokens = all.map(({ token }) => token);
    expect(await shortTokens(test.context, tokens)).toEqual(contracts);
    expect(Math.max(...given)).toBe(5_000_000);
  });

  it("can't make the audit send thousands of requests", async () => {
    const all = Array.from({ length: 2_600 }, (_, i) => lock(i + 1, { token: account(0xa000 + i) }));
    await store(all);
    deploy(all);
    for (const { token } of all) test.chain.contracts.set(token, () => burnGas());
    // The indexer stands still here, so the second look is at the same block.
    const { passed, summary } = await audit();
    expect(passed).toBe(true);
    expect(summary).toMatchObject({
      tokens: 2_600,
      differences: { unreadableTokens: 2_600 },
      all: inTrouble(2_600),
    });
    expect(summary.examples).toHaveLength(3);
    expect(summary.troubled).toHaveLength(200);
    // Each look asks nine of them at a time.
    expect(test.chain.requests.length).toBeLessThan(2 * 330);
  });

  it("can keep others from being asked, and then somebody hears about that once a day", async () => {
    const all = Array.from({ length: 700 }, (_, i) => lock(i + 1, { token: account(0xa000 + i) }));
    await store(all);
    deploy(all);
    for (const { token } of all.slice(0, 500)) test.chain.contracts.set(token, () => burnGas());
    // The first page of tokens takes more than this, so nobody asks the end of it, or the second one.
    const options = { mostRequests: 50 };
    expect((await audit(options)).summary).toMatchObject({
      tokens: 700,
      differences: { unreadableTokens: 369, unaskedTokens: 331 },
      examples: expect.arrayContaining(["too many tokens don't answer, so the others weren't asked"]),
    });
    // It looks twice. After the last token, the contract only has to say what it owes of those on the second page.
    expect(test.chain.requests).toHaveLength(2 * (50 + 1));
    const times = [];
    for (let i = 0; i < 4; i++) times.push((await auditAndKeep(options))[1]);
    // First as news, then because of what is missing, and then not again on the same day.
    expect(times).toEqual([2, 3, 3, 3]);
    const [alarm] = await test.raised();
    expect(alarm).toMatchObject({ name: "LOCK_DRIFT", detail: { unreadableTokens: 369, unaskedTokens: 331 } });
    await database.db.update(alarmMessages).set({ sentAt: sql`now() - interval '25 hours'` });
    expect(await auditAndKeep(options)).toEqual([true, 4]);
    expect(await auditAndKeep(options)).toEqual([true, 4]);
    // With enough requests, all of them are asked again.
    expect((await audit()).summary.differences).toEqual({ unreadableTokens: 500 });
  });
});

describe("a difference", () => {
  /** The contract as it was up to a block, and as it is afterwards. */
  const changing = (until: bigint, before: readonly Row[], after: readonly Row[]): FakeContract => {
    const [old, now] = [locksWith(before), locksWith(after)];
    return (data) => ((test.chain.requests.at(-1)?.block ?? 0n) <= until ? old(data) : now(data));
  };

  it("only counts if there is one again at a newer block", async () => {
    const all = [lock(1)];
    await store(all);
    deploy(all);
    test.chain.contracts.set(LOCKS, changing(BLOCK, [lock(1, { released: 299n })], all));
    moveSoonTo(BLOCK + 5n);
    expect(await audit()).toMatchObject({ passed: true, summary: { block: BLOCK + 5n } });
    expect(blocks()).toEqual([BLOCK, BLOCK + 5n]);
    expect(await test.raised()).toEqual([]);
    expect(test.lines).toHaveLength(1);
    expect(test.lines[0]).toContain("warn the locks differ, so they're compared once more");
  });

  it("is told if it's still there, with the newest facts", async () => {
    const all = [lock(1)];
    await store(all);
    deploy(all);
    test.chain.contracts.set(
      LOCKS,
      changing(BLOCK, [lock(1, { released: 299n })], [lock(1, { beneficiary: account(0xbb) })]),
    );
    moveSoonTo(BLOCK + 5n);
    const { passed } = await audit();
    expect(passed).toBe(false);
    const examples = `lock 1: beneficiary is ${account(0xb1)} in the table and ${account(0xbb)} in the contract`;
    expect(await test.raised()).toEqual([
      { name: "LOCK_DRIFT", times: 1, detail: { block: "995", wrongRows: 1, examples } },
    ]);
  });

  it("is told even if the indexer stands still", async () => {
    await store([lock(1)]);
    deploy([lock(1, { released: 0n })]);
    expect((await audit()).passed).toBe(false);
    expect(blocks()).toEqual([BLOCK]);
    expect((await test.raised()).map(({ name }) => name)).toEqual(["LOCK_DRIFT"]);
  });

  it("can't come from rows that are newer than the cursor, because nothing is compared until they fit", async () => {
    // The chain has become shorter, and a payment from a block that is gone is still in the table.
    const all = [lock(1)];
    await store(all);
    deploy([lock(1, { released: 100n })]);
    const event = {
      txHash: toHex(7, { size: 32 }),
      logIndex: 0,
      lockId: 1n,
      kind: "released",
      account: account(0xb1),
      amount: 200n,
      blockNumber: BLOCK + 1n,
      blockTime: new Date(),
    } as const;
    await database.db.insert(lockEvents).values(event);
    const waiting = audit();
    await new Promise((done) => setTimeout(done, 30));
    expect(test.chain.requests).toEqual([]);
    // The next round of the indexer.
    deploy(all);
    await moveTo(BLOCK + 3n);
    expect(await waiting).toMatchObject({ passed: true, summary: { block: BLOCK + 3n } });
    expect(blocks()).toEqual([BLOCK + 3n]);

    await database.db.update(lockEvents).set({ blockNumber: BLOCK + 9n });
    await expect(audit()).rejects.toThrow("don't belong to the block that the indexer names");
    expect(await test.raised()).toEqual([]);
  });

  it("can't come from what the indexer changes in the meantime", async () => {
    const all = [lock(1), lock(2)];
    await store(all);
    deploy(all);
    test.chain.before = async () => {
      await database.db.update(locks).set({ released: 400n }).where(eq(locks.id, 2n));
      await database.db.delete(locks).where(eq(locks.id, 1n));
      await moveTo(BLOCK + 1n);
    };
    expect(await audit()).toMatchObject({ passed: true, summary: { block: BLOCK, locks: 2 } });
  });
});

describe("short tokens", () => {
  it("are those of which the contract has less than it owes, all at one block", async () => {
    const [whole, more, short, silent, paid] = [0xd1, 0xd2, 0xd3, 0xd4, 0xd5].map(account) as Address[];
    const all = [whole, more, short, silent].map((token, i) => lock(i + 1, { token: token as Address }));
    const { contracts } = test.chain;
    contracts.set(LOCKS, locksWith(all));
    for (const [token, balance] of [
      [whole, 700n],
      [more, 701n],
      [short, 699n],
      [paid, 0n],
    ] as const) {
      contracts.set(token as Address, tokenWith(balance));
    }
    const refuses = () => {
      throw new Revert();
    };
    contracts.set(silent as Address, contract(erc20Abi, { balanceOf: refuses }));
    const tokens = [whole, more, short, silent, paid] as Address[];
    expect(await shortTokens(test.context, tokens)).toEqual([short, silent]);
    expect(blocks()).toEqual([1_000n]);
    expect(await shortTokens(test.context, [])).toEqual([]);
  });
});

describe("trouble", () => {
  it("with a node is an error, and never a difference", async () => {
    await store([lock(1)]);
    deploy([lock(1)]);
    for (const method of ["eth_getCode", "eth_call"]) {
      test.chain.before = (asked) => {
        if (asked === method) throw nodeError(-32000, "header not found");
      };
      const error = await audit().catch((error: unknown) => error);
      expect([method, isNodeTrouble(error)]).toEqual([method, true]);
    }
    // Also if it only comes when the tokens are asked.
    let calls = 0;
    test.chain.before = (asked) => {
      if (asked === "eth_call" && ++calls === 5) throw nodeError(-32005, "limit exceeded");
    };
    expect(isNodeTrouble(await audit().catch((error: unknown) => error))).toBe(true);
    expect(calls).toBe(5);
    expect(await test.raised()).toEqual([]);
  });

  it("with the database is one too, and so is an indexer that hasn't begun", async () => {
    await expect(audit()).rejects.toThrow("The indexer hasn't looked for locks yet");
    await store([lock(1)]);
    deploy([lock(1)]);
    await database.pool.query("alter table locks rename to away");
    await expect(audit()).rejects.toThrow();
    expect(await test.raised()).toEqual([]);
  });

  it("ends when the process has to stop", async () => {
    await store([lock(1)]);
    deploy([lock(1)]);
    test.chain.before = () => test.stop();
    await expect(audit()).rejects.toThrow("SIGTERM");
    expect(await test.raised()).toEqual([]);
  });
});

it("reads many locks in few requests", async () => {
  const all = Array.from({ length: 2_300 }, (_, i) => lock(i + 1, { token: account(0xa000 + (i % 700)) }));
  await store(all);
  deploy(all);
  expect(await audit()).toMatchObject({ passed: true, summary: { locks: 2_300, tokens: 700 } });
  // The code and the count, two for each page of locks, and three for each page of tokens.
  expect(test.chain.requests.length).toBe(2 + 5 * 2 + 3 + 2);
});
