import {
  alarmMessages,
  alarms,
  anchors,
  chainCursors,
  heartbeats,
  launchSteps,
  lockEvents,
  locks,
  opsRuns,
  reportFailures,
  reportStages,
  reports,
  settings,
  tokens,
  v4Pools,
} from "@kireal/db";
import { createTestDatabase, type TestDatabase } from "@kireal/db/testing";
import type { Address, Hex } from "@kireal/engine";
import { sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, inject, it } from "vitest";
import { prune } from "./prune.ts";

let database: TestDatabase;
beforeEach(async () => {
  database = await createTestDatabase(inject("databaseUrl"));
});
afterEach(() => database.close());

const token = `0x${"7".repeat(40)}` as Address;
const hash = `0x${"4".repeat(64)}` as Hex;
const ago = (age: string) => sql`now() - ${age}::interval`;
/** How many rows each table has. */
async function sizes(): Promise<Record<string, number>> {
  const { rows } = await database.pool.query<{ name: string }>(
    "select table_name as name from information_schema.tables where table_schema = 'public' order by name",
  );
  const counted = rows.map(async ({ name }) => {
    const { rows } = await database.pool.query<{ count: number }>(`select count(*)::int as count from "${name}"`);
    return [name, rows[0]?.count ?? 0] as const;
  });
  return Object.fromEntries(await Promise.all(counted));
}

describe("pruning", () => {
  it("removes failures after 30 days, records of work after 90, and stages after one", async () => {
    const { db } = database;
    const failure = (code: string, age: string) => ({ token, quote: "ETH" as const, code, detail: {}, at: ago(age) });
    await db
      .insert(reportFailures)
      .values([failure("NEW", "0"), failure("STAYS", "30 days -1 minute"), failure("GOES", "30 days 1 minute")]);
    const run = (command: string, age: string) => ({ command, commit: "c", startedAt: ago(age) });
    await db
      .insert(opsRuns)
      .values([run("new", "0"), run("stays", "90 days -1 minute"), run("goes", "90 days 1 minute")]);
    const stage = (block: bigint, age: string) => ({
      jobId: `0190a0b0-0000-7000-8000-00000000000${block}`,
      stage: "reading" as const,
      blockNumber: block,
      at: ago(age),
    });
    await db.insert(reportStages).values([stage(1n, "0"), stage(2n, "1 day -1 minute"), stage(3n, "1 day 1 minute")]);

    expect(await prune(db)).toEqual({ failures: 1, runs: 1, stages: 1 });
    const failures = await db.select().from(reportFailures).orderBy(reportFailures.id);
    expect(failures.map(({ code }) => code)).toEqual(["NEW", "STAYS"]);
    const runs = await db.select().from(opsRuns).orderBy(opsRuns.id);
    expect(runs.map(({ command }) => command)).toEqual(["new", "stays"]);
    const stages = await db.select().from(reportStages).orderBy(reportStages.jobId);
    expect(stages.map(({ blockNumber }) => blockNumber)).toEqual([1n, 2n]);
    expect(await prune(db)).toEqual({ failures: 0, runs: 0, stages: 0 });
  });

  it("removes nothing else, however old it is", async () => {
    const { db } = database;
    const longAgo = new Date("2020-01-01T00:00:00Z");
    const file = new Uint8Array([1]);
    await db.insert(reports).values({
      hash,
      token,
      quote: "ETH",
      blockNumber: 1n,
      blockTime: 1,
      snapshotHash: hash,
      snapshotGzip: file,
      resultGzip: file,
      rawBytes: 2,
      sellable: 1n,
      face: 1n,
      exitFull: 1n,
      exitFullKnown: true,
      chainCheck: "match",
      checks: [],
      meta: {},
      createdAt: longAgo,
    });
    await db.insert(tokens).values({ address: token, firstSeen: longAgo });
    await db.insert(locks).values({
      id: 1n,
      token,
      creator: token,
      beneficiary: token,
      total: 1n,
      startAt: 1,
      cliffAt: 1,
      duration: 1,
      transferable: false,
      createdTx: hash,
      createdBlock: 1n,
      createdAt: longAgo,
    });
    const event = { txHash: hash, logIndex: 0, blockNumber: 1n, blockTime: longAgo };
    await db.insert(lockEvents).values({ ...event, lockId: 1n, kind: "created", account: token });
    await db.insert(anchors).values({ ...event, reportHash: hash, token, byAddress: token, l2Block: 1n, first: true });
    const key = { currency0: token, currency1: token, fee: 1, tickSpacing: 1, hooks: token };
    await db.insert(v4Pools).values({ id: hash, ...key, blockNumber: 1n });
    const cursor = { firstBlock: 0n, nextBlock: 1n, headBlock: 1n };
    await db.insert(chainCursors).values({ stream: "locks", ...cursor, updatedAt: longAgo });
    await db.insert(settings).values({ key: "locks_open", value: true, updatedAt: longAgo });
    await db.insert(launchSteps).values({ id: "T1", state: "done", startedAt: longAgo, finishedAt: longAgo });
    const alarm = { level: "critical" as const, times: 1, detail: {}, firstAt: longAgo, lastAt: longAgo };
    await db.insert(alarms).values({ name: "LOCK_DRIFT", ...alarm });
    await db.insert(alarmMessages).values({ name: "LOCK_DRIFT", about: "", sentAt: longAgo });
    await db.insert(heartbeats).values({ service: "api", version: "1.0.0", detail: {}, at: longAgo });

    const before = await sizes();
    // Every table has something that could go by mistake.
    const pruned = ["ops_runs", "report_failures", "report_stages"];
    expect(Object.keys(before).filter((name) => before[name] === 0)).toEqual(pruned);
    expect(await prune(db)).toEqual({ failures: 0, runs: 0, stages: 0 });
    expect(await sizes()).toEqual(before);
  });
});
