import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import type { SkipReason } from "@kireal/chain";
import { chainCursors, reportFailures, reportStages, reports, tokens } from "@kireal/db";
import { createTestDatabase, type TestDatabase } from "@kireal/db/testing";
import { type Address, type Hex, KirealError, keccak256, MAX_U256, parseResult, parseSnapshot } from "@kireal/engine";
import { checkedLeg, type ReportMeta, reportMeta } from "@kireal/service-shared/report";
import { eq, sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, inject, it } from "vitest";
import { z } from "zod";
import { EnginesDisagree, type FinishedReport, type ReportRequest } from "./pipeline.ts";
import { hourlyRates, stalledStreams, storeFailure, storeReport, storeStage } from "./store.ts";

const TOKEN = `0x${"7".repeat(40)}` as Address;
const OTHER = `0x${"9".repeat(40)}` as Address;
const ID = `0x${"4".repeat(64)}` as Hex;
const ETH_REPORT: ReportRequest = { token: TOKEN, quote: "ETH" };
const vector = (name: string) =>
  new Uint8Array(readFileSync(new URL(`../../../engine/vectors/${name}`, import.meta.url)));
const same = (stored: Uint8Array, file: Uint8Array) => Buffer.compare(gunzipSync(stored), file) === 0;

/** Every reason to leave out a pool, as the chain package knows them. */
const REASONS: Record<SkipReason, number> = {
  TOO_MANY_TICKS: 1,
  BEYOND_LIMIT: 2_000,
  NO_LIQUIDITY: 3,
  FULL_FEE: 4,
  EDGE_PRICE: 5,
};
const META: ReportMeta = {
  symbol: `"★"`,
  name: null,
  decimals: 18,
  blockHash: `0x${"ab".repeat(32)}`,
  sources: 2,
  v4Pools: [
    {
      id: ID,
      currency0: `0x${"0".repeat(40)}`,
      currency1: TOKEN,
      fee: 0x800000,
      tickSpacing: 32_767,
      hooks: `0x${"c8".repeat(20)}`,
    },
  ],
  skipped: Object.keys(REASONS).map((reason) => ({ id: OTHER, reason: reason as SkipReason })),
  skippedCounts: REASONS,
  // More than a JSON number can hold.
  v2: { pair: OTHER, reserve: String((1n << 112n) - 1n) },
  lockedUntil: 4_102_444_800,
  indexPercent: 100,
  engines: { a: "1.0.0", b: "1.0.0", level: "rust" },
  requests: 400,
  ms: { reading: 1, computing: 2, checking: 3, total: 6 },
};

/** A report made of a vector. Its first check has the largest amount there is, and its second one no amount. */
function finished(id: string, meta: Partial<ReportMeta> = {}): FinishedReport {
  const [snapshotFile, resultFile] = [vector(`${id}.snapshot`), vector(`${id}.result`)];
  return {
    hash: keccak256(resultFile),
    snapshotFile,
    resultFile,
    snapshot: parseSnapshot(snapshotFile),
    data: parseResult(resultFile),
    check: {
      status: "partial",
      legs: [
        { bps: 10, pool: 0, result: "match", quoted: MAX_U256, reason: null },
        { bps: 10_000, pool: 7, result: "unavailable", quoted: null, reason: "more gas than a call may use" },
      ],
    },
    meta: { ...META, ...meta },
  };
}

let database: TestDatabase;
beforeEach(async () => {
  database = await createTestDatabase(inject("databaseUrl"));
});
afterEach(() => database.close());

const tokenRow = async (address: Address = TOKEN) =>
  (await database.db.select().from(tokens).where(eq(tokens.address, address)))[0];

describe("a stored report", () => {
  it("has both files, the main numbers, and a check and meta that the API can read", async () => {
    const report = finished("S2");
    await storeReport(database.db, ETH_REPORT, report);
    const [row, ...others] = await database.db.select().from(reports);
    expect(others).toEqual([]);
    const { snapshotGzip, resultGzip, checks, meta, createdAt, ...columns } = row as NonNullable<typeof row>;
    expect(columns).toEqual({
      hash: "0x2c2454b24a1924e6f8f9135067e72e37cde893f0d5f3d4846a719c8fedc84288",
      token: TOKEN,
      quote: "ETH",
      blockNumber: 123_456n,
      blockTime: 1_767_225_600,
      snapshotHash: "0xe14023ad3703982bf8e7eb257196bb91aee43a41d7db52b533e61dbba3df7b62",
      rawBytes: report.snapshotFile.length + report.resultFile.length,
      sellable: 650_000_000_000_000_000_000_000_000n,
      face: 6_497_412_101_884_267_907n,
      exitFull: 4_124_827_598_968_845_995n,
      exitFullKnown: true,
      chainCheck: "partial",
    });
    expect(same(snapshotGzip, report.snapshotFile)).toBe(true);
    expect(same(resultGzip, report.resultFile)).toBe(true);
    expect(reportMeta.parse(meta)).toEqual(META);
    expect(z.array(checkedLeg).parse(checks)).toEqual([
      { bps: 10, pool: 0, result: "match", quoted: String(MAX_U256), reason: null },
      { bps: 10_000, pool: 7, result: "unavailable", quoted: null, reason: "more gas than a call may use" },
    ]);
    expect(Math.abs(Date.now() - createdAt.getTime())).toBeLessThan(60_000);
  });

  it("says whether a price for the whole supply is known, which isn't the same as zero", async () => {
    // Nobody quoted the whole supply of S4. For S5 a hook pays the most.
    await storeReport(database.db, ETH_REPORT, finished("S4"));
    await storeReport(database.db, ETH_REPORT, finished("S5"));
    const rows = await database.db
      .select({ exitFull: reports.exitFull, exitFullKnown: reports.exitFullKnown })
      .from(reports)
      .orderBy(reports.exitFull);
    expect(rows).toEqual([
      { exitFull: 0n, exitFullKnown: false },
      { exitFull: 1_500_000_000_000_000_000n, exitFullKnown: true },
    ]);
  });

  it("is one row, however often and at whatever time it's stored", async () => {
    const store = (requests: number) => storeReport(database.db, ETH_REPORT, finished("S2", { requests }));
    await store(1);
    await Promise.all([2, 3, 4, 5, 6].map(store));
    const rows = await database.db.select().from(reports);
    expect(rows.map(({ meta }) => reportMeta.parse(meta).requests)).toEqual([1]);
    expect(await database.db.select().from(tokens)).toHaveLength(1);
  });

  it("keeps the token's row up to date, but not what the indexer knows about it", async () => {
    const firstSeen = new Date("2026-01-01T00:00:00Z");
    // The token once refused to say what it is.
    await database.db.insert(tokens).values({ address: TOKEN, status: "not_erc20", createdBlock: 5n, firstSeen });
    await storeReport(database.db, ETH_REPORT, finished("S2", { symbol: "OLD", name: "Old name" }));
    const row = { address: TOKEN, decimals: 18, status: "ok", createdBlock: 5n, firstSeen };
    expect(await tokenRow()).toEqual({ ...row, symbol: "OLD", name: "Old name" });
    await storeReport(database.db, ETH_REPORT, finished("S5", { symbol: "NEW", name: "New name" }));
    expect(await tokenRow()).toEqual({ ...row, symbol: "NEW", name: "New name" });
  });
});

describe("a stored failure", () => {
  const failures = () => database.db.select().from(reportFailures).orderBy(reportFailures.id);

  it("keeps the snapshot if the engines disagreed", async () => {
    const file = vector("S5.snapshot");
    await storeFailure(database.db, ETH_REPORT, new EnginesDisagree(file, "0x01", "OVERFLOW"));
    const [row] = await failures();
    expect(row).toMatchObject({ token: TOKEN, quote: "ETH", code: "ENGINES_DISAGREE" });
    const { snapshotGzip, ...detail } = (row?.detail ?? {}) as { snapshotGzip: string };
    expect(detail).toEqual({ a: "0x01", b: "OVERFLOW" });
    expect(same(Buffer.from(snapshotGzip, "base64"), file)).toBe(true);
    // The token itself did nothing wrong.
    expect(await tokenRow()).toBeUndefined();
  });

  it("keeps the snapshot also if a broken engine wrote bytes that aren't text", async () => {
    const said = `Engine B ended with SIGSEGV: ${String.fromCharCode(0, 1, 0xfffd)}`;
    await storeFailure(database.db, ETH_REPORT, new EnginesDisagree(vector("S5.snapshot"), "0x01", said));
    expect((await failures()).map(({ code }) => code)).toEqual(["ENGINES_DISAGREE"]);
  });

  it("marks a token that isn't one, and leaves it alone after any other failure", async () => {
    const fail = (token: Address, code: KirealError["code"], detail = {}) =>
      storeFailure(database.db, { token, quote: "USDG" }, new KirealError(code, detail));
    await storeReport(database.db, ETH_REPORT, finished("S2", { symbol: "S2", name: "Two" }));
    const before = await tokenRow();
    for (const code of ["NO_POOLS", "SOURCES_DISAGREE", "TOKEN_NOT_FOUND", "INTERNAL"] as const)
      await fail(TOKEN, code);
    expect(await tokenRow()).toEqual(before);
    expect(await tokenRow(OTHER)).toBeUndefined();

    await fail(TOKEN, "BAD_DECIMALS", { decimals: "255" });
    expect(await tokenRow()).toEqual({ ...before, status: "bad_decimals" });
    await fail(OTHER, "NOT_ERC20", { token: OTHER });
    expect(await tokenRow(OTHER)).toMatchObject({ status: "not_erc20", symbol: null, name: null, decimals: null });

    expect((await failures()).map(({ token, quote, code, detail }) => [token, quote, code, detail])).toEqual([
      [TOKEN, "USDG", "NO_POOLS", {}],
      [TOKEN, "USDG", "SOURCES_DISAGREE", {}],
      [TOKEN, "USDG", "TOKEN_NOT_FOUND", {}],
      [TOKEN, "USDG", "INTERNAL", {}],
      [TOKEN, "USDG", "BAD_DECIMALS", { decimals: "255" }],
      [OTHER, "USDG", "NOT_ERC20", { token: OTHER }],
    ]);
  });
});

describe("the stage of a job", () => {
  it("is the last one that was written, also after a new start at another block", async () => {
    const [job, another] = ["0190a0b0-0000-7000-8000-000000000001", "0190a0b0-0000-7000-8000-000000000002"] as const;
    const rows = () =>
      database.db
        .select({ jobId: reportStages.jobId, stage: reportStages.stage, blockNumber: reportStages.blockNumber })
        .from(reportStages)
        .orderBy(reportStages.jobId);
    await storeStage(database.db, job, "reading", null);
    expect(await rows()).toEqual([{ jobId: job, stage: "reading", blockNumber: null }]);
    await storeStage(database.db, job, "checking", 1n << 60n);
    await storeStage(database.db, another, "computing", 7n);
    expect(await rows()).toEqual([
      { jobId: job, stage: "checking", blockNumber: 1n << 60n },
      { jobId: another, stage: "computing", blockNumber: 7n },
    ]);
    await storeStage(database.db, job, "reading", null);
    expect((await rows())[0]).toEqual({ jobId: job, stage: "reading", blockNumber: null });
  });
});

describe("the rates of the last hour", () => {
  it("count the reports and the failures that Kireal is responsible for", async () => {
    const { db } = database;
    expect(await hourlyRates(db)).toEqual({ attempts: 0, failed: 0, disagreed: 0 });

    const ago = (minutes: number) => sql`now() - make_interval(mins => ${minutes})`;
    for (const id of ["S1", "S2", "S3", "S4", "S5"]) await storeReport(db, ETH_REPORT, finished(id));
    // Two of the five are older than an hour.
    for (const [id, minutes] of [["S1", 59] as const, ["S2", 61] as const, ["S3", 600] as const]) {
      await db
        .update(reports)
        .set({ createdAt: ago(minutes) })
        .where(eq(reports.hash, finished(id).hash));
    }
    const failure = (code: string, minutes: number) => ({ ...ETH_REPORT, code, detail: {}, at: ago(minutes) });
    await db.insert(reportFailures).values([
      failure("SOURCES_DISAGREE", 1),
      failure("SOURCES_DISAGREE", 59),
      failure("SOURCES_DISAGREE", 61),
      failure("ENGINES_DISAGREE", 2),
      failure("REPORT_TIMEOUT", 3),
      failure("UPSTREAM_UNAVAILABLE", 4),
      failure("INTERNAL", 5),
      failure("INTERNAL", 90),
      // Facts about tokens.
      failure("NO_POOLS", 1),
      failure("NOT_ERC20", 1),
      failure("NOTHING_SELLABLE", 1),
      failure("TOO_MANY_CALLS", 1),
    ]);
    expect(await hourlyRates(db)).toEqual({ attempts: 9, failed: 6, disagreed: 2 });
  });
});

describe("an index that doesn't go on", () => {
  it("is one that nobody has written for five minutes", async () => {
    const { db } = database;
    expect(await stalledStreams(db)).toEqual([]);
    const cursor = (stream: string, seconds: number) => ({
      stream,
      firstBlock: 0n,
      nextBlock: 1n,
      headBlock: 2n,
      updatedAt: sql`now() - make_interval(secs => ${seconds})`,
    });
    await db.insert(chainCursors).values([cursor("v4-pools", 305), cursor("locks", 290), cursor("anchors", 86_400)]);
    expect(await stalledStreams(db)).toEqual(["anchors", "v4-pools"]);
  });
});
