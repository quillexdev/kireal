import { gunzipSync } from "node:zlib";
import { type ChainCheck, reportFailures, reportStages, reports, tokens } from "@kireal/db";
import { createTestDatabase, type TestDatabase } from "@kireal/db/testing";
import { type Address, KirealError, MAX_U256 } from "@kireal/engine";
import { checkedLeg, reportMeta } from "@kireal/service-shared/report";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, inject, it } from "vitest";
import { z } from "zod";
import { EnginesDisagree } from "./pipeline.ts";
import { storeFailure, storeReport, storeStage } from "./store.ts";
import { ETH_REPORT, finished, META, OTHER, TOKEN, vector } from "./testing.ts";

const same = (stored: Uint8Array, file: Uint8Array) => Buffer.compare(gunzipSync(stored), file) === 0;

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
      correction: null,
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

  it("takes over a check that knows more if it's made again, and nothing else", async () => {
    const { db } = database;
    /** Makes the same report, with a check that can be told apart by the reason of its only leg. */
    const store = async (status: ChainCheck, turn: number) => {
      const legs = [{ bps: 10, pool: 0, result: "match", quoted: 1n, reason: `check ${turn}` }] as const;
      await storeReport(db, ETH_REPORT, { ...finished("S2", { requests: turn }), check: { status, legs } });
      const [row] = await db.select().from(reports);
      const { chainCheck, checks, ...rest } = row as NonNullable<typeof row>;
      return { check: [chainCheck, z.array(checkedLeg).parse(checks)[0]?.reason], rest };
    };
    // The first check, the second one, and which of them stays.
    const cases: [ChainCheck, ChainCheck, 1 | 2][] = [
      ["unavailable", "unavailable", 1],
      ["unavailable", "partial", 2],
      ["unavailable", "match", 2],
      ["unavailable", "differs", 2],
      ["partial", "unavailable", 1],
      ["partial", "partial", 1],
      ["partial", "match", 2],
      ["partial", "differs", 2],
      ["match", "unavailable", 1],
      ["match", "partial", 1],
      ["match", "differs", 1],
      ["differs", "unavailable", 1],
      ["differs", "partial", 1],
      ["differs", "match", 1],
    ];
    for (const [first, second, stays] of cases) {
      const before = await store(first, 1);
      const after = await store(second, 2);
      expect(after.check, `${first}, then ${second}`).toEqual([stays === 1 ? first : second, `check ${stays}`]);
      expect(after.rest).toEqual(before.rest);
      await db.delete(reports);
    }
  });

  it("keeps the token's row up to date, but not what the indexer knows about it", async () => {
    const firstSeen = new Date("2026-01-01T00:00:00Z");
    // The token once refused to say what it is.
    await database.db.insert(tokens).values({ address: TOKEN, status: "not_erc20", firstSeen });
    await storeReport(database.db, ETH_REPORT, finished("S2", { symbol: "OLD", name: "Old name" }));
    const row = { address: TOKEN, decimals: 18, status: "ok", firstSeen };
    expect(await tokenRow()).toEqual({ ...row, symbol: "OLD", name: "Old name" });
    await storeReport(database.db, ETH_REPORT, finished("S5", { symbol: "NEW", name: "New name" }));
    expect(await tokenRow()).toEqual({ ...row, symbol: "NEW", name: "New name" });
  });
});

describe("a stored failure", () => {
  const failures = () => database.db.select().from(reportFailures).orderBy(reportFailures.id);

  it("keeps the snapshot if the engines disagreed", async () => {
    const file = vector("S5.snapshot");
    const id = await storeFailure(database.db, ETH_REPORT, new EnginesDisagree(file, "0x01", "OVERFLOW"));
    const [row] = await failures();
    expect(row).toMatchObject({ id, token: TOKEN, quote: "ETH", code: "ENGINES_DISAGREE" });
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
