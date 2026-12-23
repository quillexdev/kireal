import { contract } from "@kireal/chain/testing";
import { anchors, chainCursors, reports } from "@kireal/db";
import { createTestDatabase, type TestDatabase } from "@kireal/db/testing";
import type { Address, Hex } from "@kireal/engine";
import { reportsAbi } from "@kireal/engine/abi";
import { eq } from "drizzle-orm";
import { padHex, toHex } from "viem";
import { afterEach, beforeEach, expect, inject, it } from "vitest";
import type { OpsContext } from "../context.ts";
import { anchorCheck } from "./anchor-check.ts";
import { indexCheck } from "./index-check.ts";
import { type TestContext, testContext } from "./testing.ts";

const REPORTS = `0x${"20".repeat(20)}` as Address;
const ALICE = `0x${"a1".repeat(20)}` as Address;
const BOB = `0x${"b0".repeat(20)}` as Address;
const NOBODY = `0x${"00".repeat(20)}` as Address;
const [FINAL, HEAD] = [800n, 900n];
const hashOf = (n: number) => toHex(n, { size: 32 });

let database: TestDatabase;
let test: TestContext;
let context: OpsContext;
/** What the contract says about each report. */
let first: Map<Hex, readonly [by: Address, at: bigint]>;
/** When the last block began that the indexer has read for good. */
let end: bigint;
beforeEach(async () => {
  database = await createTestDatabase(inject("databaseUrl"));
  test = testContext(database);
  context = { ...test.context, contracts: { ...test.context.contracts, reports: REPORTS } };
  test.chain.block = HEAD;
  first = new Map();
  test.chain.contracts.set(
    REPORTS,
    contract(reportsAbi, { firstAnchor: (hash: Hex) => first.get(hash) ?? [NOBODY, 0n] }),
  );
  end = test.chain.timestamp;
});
afterEach(async () => {
  test.close();
  await database.close();
});

const readTo = (block: bigint, stream: "reports" | "v4-pools" = "reports") =>
  database.db.insert(chainCursors).values({ stream, firstBlock: 1n, nextBlock: block + 1n, headBlock: HEAD });
async function store(hashes: readonly Hex[]) {
  const empty = {
    token: ALICE,
    quote: "ETH",
    snapshotHash: hashOf(0),
    checks: [],
    meta: {},
    chainCheck: "match",
  } as const;
  const sums = { rawBytes: 0, sellable: 1n, face: 1n, exitFull: 1n, exitFullKnown: true };
  const files = { snapshotGzip: new Uint8Array(), resultGzip: new Uint8Array(), blockNumber: 1n, blockTime: 1 };
  for (let i = 0; i < hashes.length; i += 1_000) {
    const part = hashes.slice(i, i + 1_000);
    await database.db.insert(reports).values(part.map((hash) => ({ ...empty, ...sums, ...files, hash })));
  }
}
/** Somebody anchors a report. The table has it too, unless `isKept` is false. */
async function anchor(hash: Hex, by: Address, at: bigint, { block = 700n, isKept = true } = {}) {
  const isFirst = !first.has(hash);
  if (isFirst) first.set(hash, [by, at]);
  if (!isKept) return;
  const row = { txHash: padHex(by, { size: 32 }), logIndex: Number(BigInt(hash)), reportHash: hash, token: ALICE };
  const place = { l2Block: 1n, first: isFirst, blockNumber: block, blockTime: new Date(Number(at) * 1_000) };
  await database.db.insert(anchors).values({ ...row, ...place, byAddress: by });
}

it("has nothing to compare before the contract is there", async () => {
  await store([hashOf(1)]);
  expect(await anchorCheck(context)).toBeNull();
});

it("finds the anchors that the table doesn't have, and those that the contract doesn't know", async () => {
  // More than fit into one page.
  const hashes = Array.from({ length: 5_004 }, (_, i) => hashOf(i + 1));
  const [right, fresh, missing] = [hashOf(1), hashOf(5_004), hashOf(2_000)];
  const [invented, stolen, moved] = [hashOf(3_000), hashOf(4_999), hashOf(5_001)];
  await store(hashes);
  await readTo(FINAL);
  await anchor(right, ALICE, end - 60n);
  await anchor(right, BOB, end - 50n);
  // The indexer hasn't read this block for good yet.
  await anchor(fresh, ALICE, end, { isKept: false });
  expect(await anchorCheck(context)).toEqual({ reports: 5_004, wrong: [] });

  await anchor(missing, ALICE, end - 1n, { isKept: false });
  await anchor(invented, ALICE, end - 60n);
  first.delete(invented);
  await anchor(stolen, ALICE, end - 60n);
  first.set(stolen, [BOB, end - 60n]);
  await anchor(moved, ALICE, end - 60n);
  first.set(moved, [ALICE, end - 61n]);
  expect(await anchorCheck(context)).toEqual({ reports: 5_004, wrong: [missing, invented, stolen, moved] });
});

it("is a part of the index check, which fails and tells people once a day", async () => {
  const [right, missing] = [hashOf(1), hashOf(2)];
  await store([right, missing]);
  await readTo(FINAL);
  await anchor(right, ALICE, end - 60n);
  // There is no pool yet that the second source could be asked about.
  await readTo(context.chain.poolManagerBlock - 1n, "v4-pools");
  const env = { ...context.env, RPC_URLS_B: ["http://127.0.0.1:1"] };
  const check = () => indexCheck({ ...context, env });
  expect(await check()).toMatchObject({
    passed: true,
    summary: { problem: null, anchors: { reports: 2, wrong: 0, examples: [] } },
  });
  expect(await test.raised()).toEqual([]);

  await anchor(missing, BOB, end - 30n, { isKept: false });
  const found = { passed: false, summary: { problem: null, anchors: { reports: 2, wrong: 1, examples: [missing] } } };
  expect(await check()).toMatchObject(found);
  expect(await check()).toMatchObject(found);
  expect(await test.raised()).toEqual([{ name: "INDEX_GAP", times: 1, detail: { anchors: 1, examples: [missing] } }]);
});

it("leaves the rows of the newest blocks alone, because the chain may still replace them", async () => {
  await store([hashOf(1)]);
  await readTo(FINAL);
  await anchor(hashOf(1), ALICE, end + 1n, { block: FINAL + 1n });
  first.delete(hashOf(1));
  expect(await anchorCheck(context)).toEqual({ reports: 1, wrong: [] });
  await database.db.update(anchors).set({ blockNumber: FINAL }).where(eq(anchors.first, true));
  expect(await anchorCheck(context)).toEqual({ reports: 1, wrong: [hashOf(1)] });
});
