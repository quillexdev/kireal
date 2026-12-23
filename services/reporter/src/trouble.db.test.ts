import { FakeChain, nodeError } from "@kireal/chain/testing";
import { chainCursors, reportFailures, reports } from "@kireal/db";
import { createTestDatabase, type TestDatabase } from "@kireal/db/testing";
import type { Log } from "@kireal/service-shared/log";
import { eq, sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, inject, it, vi } from "vitest";
import { storeReport } from "./store.ts";
import { ETH_REPORT, finished } from "./testing.ts";
import { findLag, findTrouble, hourlyRates } from "./trouble.ts";

let database: TestDatabase;
beforeEach(async () => {
  database = await createTestDatabase(inject("databaseUrl"));
});
afterEach(() => database.close());

const ago = (minutes: number) => sql`now() - make_interval(mins => ${minutes})`;
const failure = (code: string, minutes = 1) => ({ ...ETH_REPORT, code, detail: {}, at: ago(minutes) });

describe("the rates of the last hour", () => {
  it("count the reports and the failures that Kireal is responsible for", async () => {
    const { db } = database;
    expect(await hourlyRates(db)).toEqual({ attempts: 0, failed: 0, disagreed: 0 });

    for (const id of ["S1", "S2", "S3", "S4", "S5"]) await storeReport(db, ETH_REPORT, finished(id));
    // Two of the five are older than an hour.
    for (const [id, minutes] of [["S1", 59] as const, ["S2", 61] as const, ["S3", 600] as const]) {
      await db
        .update(reports)
        .set({ createdAt: ago(minutes) })
        .where(eq(reports.hash, finished(id).hash));
    }
    await db.insert(reportFailures).values([
      failure("SOURCES_DISAGREE", 1),
      failure("SOURCES_DISAGREE", 59),
      failure("SOURCES_DISAGREE", 61),
      failure("ENGINES_DISAGREE", 2),
      failure("REPORT_TIMEOUT", 3),
      failure("UPSTREAM_UNAVAILABLE", 4),
      failure("INTERNAL", 5),
      failure("INTERNAL", 90),
      failure("TOO_MANY_CALLS", 6),
      // Facts about tokens.
      failure("NO_POOLS"),
      failure("NOT_ERC20"),
      failure("NOTHING_SELLABLE"),
      failure("TOO_MANY_TICKS"),
    ]);
    expect(await hourlyRates(db)).toEqual({ attempts: 10, failed: 7, disagreed: 2 });
  });
});

describe("a late index", () => {
  /** Blocks come every 100 ms. */
  const PER_SECOND = 10n;
  const HEAD = 40_000_000n;
  /** The time of that block, and of the clock. */
  const NOW = 1_800_000_000;
  beforeEach(() => void vi.useFakeTimers({ toFake: ["Date"], now: NOW * 1000 }));
  afterEach(() => void vi.useRealTimers());

  /** A source whose newest block is this many seconds old. */
  function source(age = 0) {
    const chain = new FakeChain();
    chain.block = HEAD - BigInt(age) * PER_SECOND;
    // The time of the block that was asked for last.
    const timestamp = () => BigInt(NOW) - (HEAD - (chain.requests.at(-1)?.block ?? HEAD)) / PER_SECOND;
    Object.defineProperty(chain, "timestamp", { get: timestamp });
    return chain;
  }
  /** Where the index is: this many seconds behind the chain, and this many since it last got further. */
  const write = async (places: Record<string, { behind?: number; idle?: number }>) => {
    const rows = Object.entries(places).map(([stream, { behind = 0, idle = 0 }]) => ({
      stream,
      firstBlock: 0n,
      nextBlock: 1n,
      headBlock: HEAD - BigInt(behind) * PER_SECOND,
      updatedAt: new Date((NOW - idle) * 1000),
    }));
    await database.db.delete(chainCursors);
    await database.db.insert(chainCursors).values(rows);
  };
  const late = (stream: string, reason: string, seconds?: number) => [
    "INDEXER_LAG",
    { stream, reason, seconds },
    stream,
  ];
  const behindB = (seconds: number) => [
    "INDEXER_LAG",
    { source: "A", reason: "it is behind source B", seconds },
    "source A",
  ];

  let warnings: string[];
  beforeEach(() => {
    warnings = [];
  });
  const log = { warn: (_: unknown, text: string) => warnings.push(text) } as unknown as Log;
  const look = ({ a = source(), b = null as FakeChain | null, contractsReady = true } = {}) =>
    findLag({ db: database.db, a: a.client, b: b?.client ?? null, contractsReady, log });

  it("is one that hasn't got further for five minutes, or that ends five minutes before the newest block", async () => {
    await write({ "v4-pools": { idle: 300 }, locks: { behind: 300 }, reports: { behind: 1 } });
    expect(await look()).toEqual([]);
    // One stands still like its node, one goes on but is slower than the chain, and one is right.
    await write({ "v4-pools": { idle: 301 }, locks: { behind: 301 }, reports: {} });
    const [still, slow] = [
      late("v4-pools", "it stands still", 301),
      late("locks", "it is behind the newest block", 301),
    ];
    expect(await look()).toEqual([still, slow]);
    // Before the contracts exist, there is nothing else to read.
    expect(await look({ contractsReady: false })).toEqual([still]);
    // Late in both ways, but once is enough.
    await write({ "v4-pools": {}, locks: {}, reports: { behind: 86_400, idle: 86_400 } });
    expect(await look()).toEqual([late("reports", "it stands still", 86_400)]);
    expect(warnings).toEqual([]);
  });

  it("is also one that was never read, once there is something to read", async () => {
    const never = (stream: string) => late(stream, "it was never read");
    expect(await look({ contractsReady: false })).toEqual([never("v4-pools")]);
    expect(await look()).toEqual([never("v4-pools"), never("locks"), never("reports")]);
    await write({ "v4-pools": {} });
    expect(await look({ contractsReady: false })).toEqual([]);
    expect(await look()).toEqual([never("locks"), never("reports")]);
  });

  it("is still noticed by its own time if source A doesn't answer", async () => {
    await write({ "v4-pools": { idle: 301 }, locks: { behind: 900 }, reports: {} });
    const a = source();
    a.before = () => {
      throw nodeError(429, "Too Many Requests");
    };
    expect(await look({ a, b: source() })).toEqual([late("v4-pools", "it stands still", 301)]);
    expect(warnings).toEqual(["couldn't read the newest block"]);
    // It has the newest block, but not the older one.
    const half = source();
    half.before = () => {
      if (half.requests.length > 1) throw nodeError(-32_000, "header not found");
    };
    await write({ "v4-pools": {}, locks: { behind: 900, idle: 301 }, reports: { behind: 900 } });
    warnings = [];
    expect(await look({ a: half })).toEqual([late("locks", "it stands still", 301)]);
    expect(warnings).toEqual(["couldn't tell how far the index is"]);
  });

  it("can also come from source A, if that one is more than two minutes behind source B", async () => {
    await write({ "v4-pools": {}, locks: {}, reports: {} });
    expect(await look({ a: source(120), b: source() })).toEqual([]);
    expect(await look({ a: source(121), b: source() })).toEqual([behindB(121)]);
    // The other way round, the index is right.
    expect(await look({ a: source(), b: source(3_600) })).toEqual([]);
    expect(warnings).toEqual([]);
  });

  it("is noticed after five minutes if source A is late and there is no source B to compare it with", async () => {
    await write({ "v4-pools": {}, locks: {}, reports: { behind: 302 } });
    expect(await look({ a: source(300), contractsReady: false })).toEqual([]);
    const behind = (stream: string, seconds: number) => late(stream, "it is behind the newest block", seconds);
    const all = [behind("v4-pools", 301), behind("locks", 301), behind("reports", 302)];
    expect(await look({ a: source(301) })).toEqual(all);
    expect(warnings).toEqual([]);
    const b = source();
    b.before = () => {
      throw nodeError(503, "Service Unavailable");
    };
    expect(await look({ a: source(301), b })).toEqual(all);
    expect(warnings).toEqual(["couldn't read the newest block"]);
  });
});

describe("trouble", () => {
  const huge = 10 ** 15;
  const fail = (...codes: string[]) => database.db.insert(reportFailures).values(codes.map((code) => failure(code)));
  /** Reports that worked in this hour. */
  const succeed = (count: number) =>
    database.db.execute(sql`
      insert into reports select n::text, token, quote, block_number, block_time, snapshot_hash, snapshot_gzip,
        result_gzip, raw_bytes, sellable, face, exit_full, exit_full_known, chain_check, checks, meta, now()
      from reports, generate_series(1, ${count}) n where hash = ${finished("S1").hash}`);

  it("is found while there are few reports, but not after one or two failures", async () => {
    const { db } = database;
    expect(await findTrouble(db, huge)).toEqual([]);
    // Every single report fails, but it could still be a coincidence.
    await fail("SOURCES_DISAGREE", "UPSTREAM_UNAVAILABLE");
    expect(await findTrouble(db, huge)).toEqual([]);
    await fail("REPORT_TIMEOUT", "NO_POOLS", "NO_POOLS");
    expect(await findTrouble(db, huge)).toEqual([["REPORT_FAILURES", { attempts: 3, failed: 3 }]]);
    await fail("SOURCES_DISAGREE", "SOURCES_DISAGREE");
    expect(await findTrouble(db, huge)).toEqual([
      ["REPORT_FAILURES", { attempts: 5, failed: 5 }],
      ["SOURCES_DISAGREE", { attempts: 5, disagreed: 3 }],
    ]);
  });

  it("is a share of all reports: more than a fifth, or more than a twentieth if the sources disagree", async () => {
    const { db } = database;
    await storeReport(db, ETH_REPORT, finished("S1"));
    await fail(...Array<string>(4).fill("INTERNAL"));
    await succeed(15);
    // 4 of 20 are exactly a fifth.
    expect(await findTrouble(db, huge)).toEqual([]);
    await fail("INTERNAL");
    expect(await findTrouble(db, huge)).toEqual([["REPORT_FAILURES", { attempts: 21, failed: 5 }]]);
    await database.pool.query("truncate report_failures");
    await fail(...Array<string>(3).fill("SOURCES_DISAGREE"));
    await db.execute(sql`delete from reports where hash <> ${finished("S1").hash}`);
    await succeed(56);
    expect(await findTrouble(db, huge)).toEqual([]);
    await db.execute(sql`delete from reports where hash = '56'`);
    expect(await findTrouble(db, huge)).toEqual([["SOURCES_DISAGREE", { attempts: 59, disagreed: 3 }]]);
  });

  it("is also a volume that is nearly full", async () => {
    const { db, pool } = database;
    const { rows } = await pool.query<{ bytes: string }>("select pg_database_size(current_database()) as bytes");
    const bytes = Number(rows[0]?.bytes);
    expect(await findTrouble(db, bytes * 1.45)).toEqual([]);
    expect(await findTrouble(db, bytes * 1.4)).toEqual([["DATABASE_FULL", { percent: 71 }]]);
  });
});
