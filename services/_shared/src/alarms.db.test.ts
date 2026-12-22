import { alarms } from "@kireal/db";
import { createTestDatabase, type TestDatabase } from "@kireal/db/testing";
import { afterEach, beforeEach, describe, expect, inject, it } from "vitest";
import { Alarms } from "./alarms.ts";
import type { Log } from "./log.ts";

let database: TestDatabase;
let warnings: string[];
beforeEach(async () => {
  database = await createTestDatabase(inject("databaseUrl"));
  warnings = [];
});
afterEach(() => database.close());

/** One of the processes that write to this database. */
const replica = () => {
  const log = { error() {}, warn: (_: unknown, text: string) => warnings.push(text) } as unknown as Log;
  return new Alarms("production", log, database.db, undefined);
};
const stored = () => database.db.select().from(alarms).orderBy(alarms.name);

describe("alarms in the database", () => {
  it("are counted over all replicas, with what the last one said", async () => {
    const [one, other] = [replica(), replica()];
    await one.raise("CHECK_DIFFERS", { block: 1n, token: "0xabc" });
    const [before] = await stored();
    expect(before).toMatchObject({ level: "critical", times: 1, detail: { block: "1", token: "0xabc" } });
    expect(before?.firstAt).toEqual(before?.lastAt);
    await Promise.all([one, other, one, other].map((alarm) => alarm.raise("CHECK_DIFFERS", { block: 2n })));
    await other.raise("BACKUP_FAILED", {});
    const rows = await stored();
    expect(rows).toMatchObject([
      { name: "BACKUP_FAILED", level: "medium", times: 1, detail: {} },
      { name: "CHECK_DIFFERS", level: "critical", times: 5, detail: { block: "2" } },
    ]);
    expect(rows[1]?.firstAt).toEqual(before?.firstAt);
    expect(Number(rows[1]?.lastAt)).toBeGreaterThan(Number(before?.lastAt));
    expect(warnings).toEqual([]);
  });

  it("don't fail without it, because the log has them too", async () => {
    await database.pool.query("drop table alarms");
    await replica().raise("LOCK_DRIFT", {});
    expect(warnings).toEqual(["couldn't store an alarm"]);
  });
});
