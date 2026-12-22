import { chainCursors, reportFailures, reports } from "@kireal/db";
import { createTestDatabase, type TestDatabase } from "@kireal/db/testing";
import { eq, sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, inject, it } from "vitest";
import { storeReport } from "./store.ts";
import { ETH_REPORT, finished } from "./testing.ts";
import { findTrouble, hourlyRates, stalledStreams } from "./trouble.ts";

let database: TestDatabase;
beforeEach(async () => {
  database = await createTestDatabase(inject("databaseUrl"));
});
afterEach(() => database.close());

const ago = (minutes: number) => sql`now() - make_interval(mins => ${minutes})`;
const failure = (code: string, minutes = 1) => ({ ...ETH_REPORT, code, detail: {}, at: ago(minutes) });
const cursor = (stream: string, seconds: number) => ({
  stream,
  firstBlock: 0n,
  nextBlock: 1n,
  headBlock: 2n,
  updatedAt: sql`now() - make_interval(secs => ${seconds})`,
});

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

describe("an index that doesn't go on", () => {
  it("is one that nobody has written for five minutes", async () => {
    const { db } = database;
    expect(await stalledStreams(db)).toEqual([]);
    await db.insert(chainCursors).values([cursor("v4-pools", 305), cursor("locks", 290), cursor("anchors", 86_400)]);
    expect(await stalledStreams(db)).toEqual(["anchors", "v4-pools"]);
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

  it("is also an index that stands still, and a volume that is nearly full", async () => {
    const { db, pool } = database;
    await db.insert(chainCursors).values([cursor("v4-pools", 305), cursor("locks", 290), cursor("anchors", 400)]);
    const { rows } = await pool.query<{ bytes: string }>("select pg_database_size(current_database()) as bytes");
    const bytes = Number(rows[0]?.bytes);
    const lag = ["INDEXER_LAG", { streams: "anchors v4-pools" }];
    expect(await findTrouble(db, bytes * 1.45)).toEqual([lag]);
    expect(await findTrouble(db, bytes * 1.4)).toEqual([lag, ["DATABASE_FULL", { percent: 71 }]]);
  });
});
