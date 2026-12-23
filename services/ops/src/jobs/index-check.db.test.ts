import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { ETH, MAINNET, type V4Pool } from "@kireal/chain";
import { type FakeChain, FakeUniswap, nodeError } from "@kireal/chain/testing";
import { alarmMessages, chainCursors, opsRuns, v4Pools } from "@kireal/db";
import { createTestDatabase, type TestDatabase } from "@kireal/db/testing";
import type { Address } from "@kireal/engine";
import { jsonValue, toJson } from "@kireal/service-shared/json";
import { eq, sql } from "drizzle-orm";
import { RpcRequestError, toHex } from "viem";
import { afterEach, beforeEach, describe, expect, inject, it } from "vitest";
import type { CommandResult, OpsContext } from "../context.ts";
import { indexCheck } from "./index-check.ts";
import { type TestContext, testContext } from "./testing.ts";

const FIRST = MAINNET.poolManagerBlock;
const KEY = "the-key-of-a-node";

let database: TestDatabase;
let test: TestContext;
/** The chain, with every pool that was ever made. */
let uniswap: FakeUniswap;
let servers: Server[];
beforeEach(async () => {
  database = await createTestDatabase(inject("databaseUrl"));
  test = testContext(database);
  uniswap = new FakeUniswap();
  uniswap.chain.block = 60_000n;
  servers = [];
});
afterEach(async () => {
  await test.stop();
  test.close();
  for (const server of servers) {
    server.closeAllConnections();
    server.close();
  }
  await database.close();
});

interface Behaviour {
  /** How many blocks it gives at once. */
  readonly most?: bigint;
  readonly chainId?: number;
  readonly head?: bigint;
  /** Whether it can show this block. */
  readonly has?: (block: bigint) => boolean;
  /** Changes what it says about some blocks. It may throw what a node would answer. */
  readonly logs?: (
    logs: readonly unknown[],
    from: bigint,
    to: bigint,
  ) => readonly unknown[] | Promise<readonly unknown[]>;
}
interface FakeNode {
  readonly url: string;
  /** The blocks that it was asked about, also those that it refused. */
  readonly asked: (readonly [from: bigint, to: bigint])[];
  /** What every single request wanted. */
  readonly methods: string[];
}
const logsOf = async ({ client }: FakeChain, params: unknown) =>
  (await client.request({ method: "eth_getLogs", params } as never)) as readonly unknown[];
/** A node of the second source, with the same chain behind it. */
async function node({
  most = 2_000n,
  chainId = MAINNET.chainId,
  head,
  has = () => true,
  logs = (all) => all,
}: Behaviour = {}) {
  const asked: [bigint, bigint][] = [];
  const methods: string[] = [];
  const answer = async (method: string, params: readonly unknown[]) => {
    methods.push(method);
    if (method === "eth_chainId") return `0x${chainId.toString(16)}`;
    if (method === "eth_blockNumber") return `0x${(head ?? uniswap.chain.block).toString(16)}`;
    if (method === "eth_getBlockByNumber") {
      return has(BigInt(params[0] as string)) ? uniswap.chain.client.request({ method, params } as never) : null;
    }
    expect(method).toBe("eth_getLogs");
    const [{ fromBlock, toBlock }] = params as [{ readonly fromBlock: string; readonly toBlock: string }];
    const [from, to] = [BigInt(fromBlock), BigInt(toBlock)];
    asked.push([from, to]);
    if (to - from >= most) throw nodeError(-32_602, `query exceeds max block range ${most}`);
    return logs(await logsOf(uniswap.chain, params), from, to);
  };
  const server = createServer(async (request, response) => {
    let body = "";
    for await (const part of request) body += part;
    const { id, method, params } = JSON.parse(body);
    const reply = await answer(method, params).then(
      (result) => ({ result }),
      (error: unknown) => {
        if (!(error instanceof RpcRequestError)) throw error;
        return { error: { code: error.code, message: error.details } };
      },
    );
    response.setHeader("content-type", "application/json");
    response.end(JSON.stringify({ jsonrpc: "2.0", id, ...reply }));
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  servers.push(server);
  const { port } = server.address() as AddressInfo;
  return { url: `http://127.0.0.1:${port}/${KEY}`, asked, methods } satisfies FakeNode;
}

const market = { spacing: 60, sqrtPrice: 2n ** 96n, positions: [] };
const token = (n: number) => `0x${(0xf000 + n).toString(16).padStart(40, "0")}` as Address;
/** Somebody makes a pool in this block. Everybody can see it, but the indexer hasn't written it down. */
const make = (n: number, block: bigint): V4Pool =>
  uniswap.addV4({ currency0: ETH, currency1: token(n), fee: 3_000, hooks: ETH }, market, { opened: block });
const write = (pool: V4Pool, blockNumber: bigint) => database.db.insert(v4Pools).values({ ...pool, blockNumber });
const makeAndWrite = async (n: number, block: bigint) => {
  const pool = make(n, block);
  await write(pool, block);
  return pool;
};
/** The first block that isn't final yet. */
const readUpTo = (next: bigint) =>
  database.db
    .insert(chainCursors)
    .values({ stream: "v4-pools", firstBlock: FIRST, nextBlock: next, headBlock: next })
    .onConflictDoUpdate({ target: chainCursors.stream, set: { nextBlock: next } });

/** What the scheduler does: every result is kept, and the next run goes on from there. */
async function check(
  nodes: readonly FakeNode[],
  options: Parameters<typeof indexCheck>[1] = {},
): Promise<CommandResult> {
  const env = { ...test.context.env, RPC_URLS_B: nodes.map(({ url }) => url) };
  const context: OpsContext = { ...test.context, client: uniswap.chain.client, env };
  const result = await indexCheck(context, options);
  const summary = jsonValue(result.summary);
  await database.db.insert(opsRuns).values({ command: "index-check", commit: "c", passed: result.passed, summary });
  return result;
}

describe("the check of the index", () => {
  it("compares every final block once, and later only the new ones", async () => {
    for (const [n, block] of [FIRST, 11_068n, 11_069n, 19_999n].entries()) await makeAndWrite(n, block);
    // Nobody can sell this one for something that Kireal reports, so it isn't in the index.
    uniswap.addV4({ currency0: token(1), currency1: token(2), fee: 500, hooks: ETH }, market, { opened: 12_000n });
    // The indexer has seen this block already, but it isn't final.
    make(8, 20_000n);
    await readUpTo(20_000n);
    const strict = await node();
    const first = await check([strict]);
    const { host } = new URL(strict.url);
    expect(first).toEqual({
      passed: true,
      summary: {
        ...{ from: FIRST, to: 19_999n, end: 19_999n, percent: 100, unfinished: false },
        ...{ pools: 4, contents: { v4_pools: { rows: 4, hash: expect.any(String) } }, wrong: [], problem: null },
        ...{ requests: strict.methods.length, nodes: [{ host, requests: strict.methods.length, leftOut: null }] },
        // The contract for reports doesn't exist yet.
        anchors: null,
      },
    });
    const answered = strict.asked.slice(1).filter(([from, to]) => to - from < 2_000n);
    expect(answered.map(([from]) => from)).toEqual([FIRST, 11_070n, 13_070n, 15_070n, 17_070n, 19_070n]);
    // One request for the network, one for the newest block, a few that are refused, and two for each answer.
    expect(strict.methods.length - 2 * answered.length).toBeLessThan(6);

    await makeAndWrite(9, 20_500n);
    await readUpTo(21_000n);
    await expect(check([strict])).resolves.toMatchObject({
      passed: false,
      summary: { from: 20_000n, to: 20_999n, pools: 2, wrong: [{ is: "missing", block: 20_000n }] },
    });
    const before = strict.methods.length;
    expect((await check([strict])).summary).toMatchObject({ from: 21_000n, to: 20_999n, percent: 100, pools: 0 });
    expect(strict.methods).toHaveLength(before);
  });

  it("finds pools that are missing, too many or different, and remembers them until they're right", async () => {
    const missing = make(1, 12_000n);
    const moved = make(2, 14_500n);
    await write(moved, 14_400n);
    const never = { ...missing, id: `0x${"77".repeat(32)}`, fee: 77 } as const;
    await write(never, 16_000n);
    await makeAndWrite(4, 15_000n);
    await readUpTo(30_000n);
    const nodes = [await node()];
    const wrong = [
      { id: missing.id, is: "missing", block: 12_000n },
      { id: moved.id, is: "different", block: 14_500n },
      { id: never.id, is: "extra", block: 16_000n },
    ];
    const first = await check(nodes);
    expect(first).toMatchObject({ passed: false, summary: { to: 29_999n, percent: 100, wrong, problem: null } });
    const alarm = {
      name: "INDEX_GAP",
      times: 1,
      detail: {
        ...{ from: "12000", to: "16000", missing: 1, extra: 1, different: 1 },
        examples: [`${missing.id} is missing`, `${moved.id} is different`, `${never.id} is extra`],
      },
    };
    expect(await test.raised()).toEqual([alarm]);
    // They are far behind now, and no node talks about them any more.
    expect(await check(nodes)).toMatchObject({ passed: false, summary: { pools: 0, wrong } });
    expect(await test.raised()).toEqual([alarm]);
    await database.db.update(alarmMessages).set({ sentAt: sql`now() - interval '25 hours'` });
    await check(nodes);
    expect(await test.raised()).toEqual([{ ...alarm, times: 2 }]);

    // Something else is wrong now, so people hear about it at once.
    await write(missing, 12_000n);
    expect(await check(nodes)).toMatchObject({ passed: false, summary: { wrong: wrong.slice(1) } });
    expect(await test.raised()).toMatchObject([{ times: 3, detail: { from: "14500", missing: 0, extra: 1 } }]);
    await database.db.delete(v4Pools).where(eq(v4Pools.id, never.id));
    await database.db.update(v4Pools).set({ blockNumber: 14_500n }).where(eq(v4Pools.id, moved.id));
    expect(await check(nodes)).toMatchObject({ passed: true, summary: { wrong: [] } });
    expect(await test.raised()).toMatchObject([{ times: 3 }]);
  });

  it("doesn't go past blocks with too many wrong pools", async () => {
    const pools = Array.from({ length: 101 }, (_, n) => ({ ...make(n, 11_500n + BigInt(n)), at: 11_500n + BigInt(n) }));
    pools.push({ ...make(200, 9_500n), at: 9_500n });
    await readUpTo(30_000n);
    const nodes = [await node()];
    const problem = "Too many pools are wrong, so it doesn't go past the block 11070";
    const stuck = { from: FIRST, to: 11_069n, percent: 9.5, unfinished: true, problem };
    const { passed, summary } = await check(nodes);
    expect([passed, summary]).toEqual([false, expect.objectContaining(stuck)]);
    expect(summary.wrong).toHaveLength(100);
    expect(await test.raised()).toMatchObject([{ times: 1, detail: { from: "9500", to: "11600", missing: 102 } }]);
    expect((await check(nodes)).summary).toMatchObject({ ...stuck, from: 11_070n });
    expect(await test.raised()).toMatchObject([{ times: 1 }]);
    // Once the indexer has read them again, it goes on. One of them is in a block that it had already compared.
    for (const { at, ...pool } of pools) await write(pool, at);
    expect(await check(nodes)).toMatchObject({ passed: true, summary: { from: FIRST, percent: 100, pools: 102 } });
  });

  it("takes many runs for the first walk, and says how far it is", async () => {
    // These blocks are so old that every machine has them, so one request for each question is enough.
    uniswap.chain.block = 10_000_000n;
    for (let n = 0; n < 10; n++) await makeAndWrite(n, FIRST + 3_000n * BigInt(n));
    await readUpTo(FIRST + 40_000n);
    const strict = await node();
    const seen: unknown[] = [];
    let pools = 0;
    for (;;) {
      const { passed, summary } = await check([strict], { mostRequests: 9 });
      expect(passed).toBe(true);
      expect(summary.requests).toBeLessThan(11);
      pools += Number(summary.pools);
      seen.push([summary.percent, summary.unfinished]);
      if (!summary.unfinished) break;
    }
    expect(seen).toEqual([
      [25, true],
      [50, true],
      [75, true],
      [100, false],
    ]);
    expect(pools).toBe(10);
    expect(strict.methods).not.toContain("eth_getBlockByNumber");
  });

  it("ends in time, however slow the nodes are", async () => {
    await readUpTo(50_000n);
    const slow = await node({
      async logs(logs) {
        await new Promise((done) => setTimeout(done, 60));
        return logs;
      },
    });
    const begun = Date.now();
    const { passed, summary } = await check([slow], { mostMs: 500 });
    expect(Date.now() - begun).toBeLessThan(2_000);
    expect([passed, summary.unfinished, summary.problem]).toEqual([true, true, null]);
    expect(summary.to).toBeGreaterThan(FIRST);
  });

  it("begins again if the index did", async () => {
    await readUpTo(30_000n);
    const nodes = [await node()];
    await check(nodes);
    const missing = make(1, 9_500n);
    await readUpTo(15_000n);
    const wrong = [{ id: missing.id, is: "missing", block: 9_500n }];
    expect((await check(nodes)).summary).toMatchObject({ from: FIRST, to: 14_999n, wrong });
  });

  it("compares old blocks again if their rows have changed, because nobody has looked at these", async () => {
    const [kept, lost] = [await makeAndWrite(1, 9_500n), await makeAndWrite(2, 12_000n)];
    const missing = make(3, 14_000n);
    await readUpTo(30_000n);
    const nodes = [await node()];
    await check(nodes);
    // Somebody has let the indexer read everything again. It has found that pool now, and has left out another one.
    await write(missing, 14_000n);
    await database.db.delete(v4Pools).where(eq(v4Pools.id, lost.id));
    await readUpTo(31_000n);
    const wrong = [{ id: lost.id, is: "missing", block: 12_000n }];
    expect(await check(nodes)).toMatchObject({ passed: false, summary: { from: FIRST, to: 30_999n, pools: 3, wrong } });
    // One row with other contents is enough, although there are as many as before.
    await write(lost, 12_000n);
    await check(nodes);
    await database.db.update(v4Pools).set({ fee: 500 }).where(eq(v4Pools.id, kept.id));
    const different = [{ id: kept.id, is: "different", block: 9_500n }];
    expect(await check(nodes)).toMatchObject({ passed: false, summary: { from: FIRST, wrong: different } });
    // It's still wrong the next time, although its block is right.
    expect(await check(nodes)).toMatchObject({ passed: false, summary: { from: 31_000n, wrong: different } });
  });

  it("isn't done if the process has to stop, and keeps what the last run has found", async () => {
    await readUpTo(30_000n);
    await check([await node()], { mostRequests: 5 });
    const stopping = await node({
      async logs(logs) {
        await test.stop();
        return logs;
      },
    });
    const { chain } = uniswap;
    const env = { ...test.context.env, RPC_URLS_B: [stopping.url] };
    await expect(indexCheck({ ...test.context, client: chain.client, env })).rejects.toThrow("SIGTERM");
    expect(stopping.asked[0]?.[0]).toBeGreaterThan(FIRST);
  });

  it("needs an index", async () => {
    await expect(check([await node()])).rejects.toThrow("The indexer hasn't looked for pools yet");
  });
});

describe("a node of the second source", () => {
  it("gives way to the next one if it doesn't give events, and says why", async () => {
    await makeAndWrite(1, 9_500n);
    await readUpTo(20_000n);
    const refusing = await node({
      logs() {
        throw nodeError(-32_602, "Archive requests require a personal token");
      },
    });
    const [other, behind, generous] = [
      await node({ chainId: 1 }),
      await node({ head: 9_000n }),
      await node({ most: 10n ** 6n }),
    ];
    const gone = { url: `http://127.0.0.1:1/${KEY}`, asked: [], methods: [] };
    const { passed, summary } = await check([refusing, other, gone, behind, generous]);
    expect([passed, summary.to, summary.pools]).toEqual([true, 19_999n, 1]);
    const reasons = (summary.nodes as { leftOut: string | null }[]).map(({ leftOut }) => leftOut);
    expect(reasons).toEqual([
      "Archive requests require a personal token",
      "It belongs to the network 1",
      expect.any(String),
      "It ends at the block 9000",
      null,
    ]);
    // Nobody asks a second time whoever says no.
    expect([refusing, other, behind].map(({ asked }) => asked.length)).toEqual([1, 0, 0]);
    expect(generous.asked.length).toBeLessThan(6);
    expect(test.lines).toHaveLength(4);
    expect(toJson([summary, test.lines])).not.toContain(KEY);
  });

  it("proves nothing if it leaves out pools that the chain has, or shows others", async () => {
    await makeAndWrite(1, 9_500n);
    await makeAndWrite(2, 12_000n);
    await readUpTo(20_000n);
    const forgetful = await node({ logs: (logs, _, to) => (to > 12_000n ? [] : logs) });
    const elsewhere = new FakeUniswap();
    elsewhere.addV4({ currency0: ETH, currency1: token(3), fee: 500, hooks: ETH }, market, { opened: 12_500n });
    const inventive = await node({
      async logs(logs, from, to) {
        const params = [{ address: MAINNET.uniswap.poolManager, fromBlock: toHex(from), toBlock: toHex(to) }];
        return [...logs, ...(await logsOf(elsewhere.chain, params))];
      },
    });
    const honest = await node();
    const { passed, summary } = await check([forgetful, inventive, honest]);
    expect([passed, summary.pools, summary.to]).toEqual([true, 2, 19_999n]);
    const unfit = "Its events don't fit the pools that the chain has";
    expect(summary.nodes).toMatchObject([{ leftOut: unfit }, { leftOut: unfit }, { leftOut: null }]);
    expect(await test.raised()).toEqual([]);
  });

  it("has to have the newest blocks, because one that is behind says that nothing has happened there", async () => {
    const missing = make(1, 19_000n);
    await readUpTo(20_000n);
    // The first of its machines ends before the pool, and the second one has everything.
    let isBehind = true;
    const shared = await node({
      most: 50_000n,
      logs: (logs) => (isBehind ? [] : logs),
      has() {
        const isThere = !isBehind;
        isBehind = false;
        return isThere;
      },
    });
    expect((await check([shared])).summary).toMatchObject({
      ...{ to: 19_999n, percent: 100 },
      wrong: [{ id: missing.id, is: "missing", block: 19_000n }],
    });
  });

  it("is missed if there is no other one, and then the run hasn't passed", async () => {
    await makeAndWrite(1, 9_500n);
    await makeAndWrite(2, 16_000n);
    await readUpTo(20_000n);
    const forgetful = await node({ logs: (logs, _, to) => (to > 15_000n ? [] : logs) });
    const first = await check([forgetful]);
    const problem = "No node of the second source says which pools the block 15070 has";
    expect(first).toMatchObject({ passed: false, summary: { to: 15_069n, unfinished: true, pools: 1, problem } });
    expect(await test.raised()).toEqual([]);
    expect(await check([])).toMatchObject({
      passed: false,
      summary: { to: 15_069n, problem: "There is no second source here, because RPC_URLS_B is empty" },
    });
    // As soon as there is one, it goes on from there.
    expect(await check([await node()])).toMatchObject({
      passed: true,
      summary: { from: 15_070n, to: 19_999n, pools: 1 },
    });
  });
});
