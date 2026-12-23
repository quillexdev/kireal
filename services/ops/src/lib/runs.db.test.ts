import { opsRuns } from "@kireal/db";
import { createTestDatabase, type TestDatabase } from "@kireal/db/testing";
import { afterEach, beforeEach, describe, expect, inject, it } from "vitest";
import { finishedRuns, newestRunOf } from "./runs.ts";

const [HERE, BEFORE] = ["a".repeat(40), "b".repeat(40)] as const;
const at = (minute: number) => new Date(Date.UTC(2027, 0, 10, 12, minute));

let database: TestDatabase;
beforeEach(async () => {
  database = await createTestDatabase(inject("databaseUrl"));
});
afterEach(() => database.close());

/** Stores a run that began in this minute. Without a result, it was interrupted. */
async function ran(minute: number, passed: boolean | null, changes: Partial<typeof opsRuns.$inferInsert> = {}) {
  const run = { command: "acceptance", commit: HERE, passed, summary: { "reports-live": [] }, startedAt: at(minute) };
  await database.db.insert(opsRuns).values({ ...run, finishedAt: passed === null ? null : at(minute + 1), ...changes });
}
const newest = async () => (await newestRunOf(database.db, "reports-live", HERE))?.startedAt.getUTCMinutes() ?? null;

describe("the newest run of a suite", () => {
  it("counts alone, whether it has passed or not", async () => {
    expect(await newest()).toBe(null);
    await ran(10, true);
    await ran(20, false);
    expect(await newestRunOf(database.db, "reports-live", HERE)).toMatchObject({ passed: false, startedAt: at(20) });
    await ran(30, true, { summary: { api: [], "reports-live": [] } });
    expect(await newestRunOf(database.db, "reports-live", HERE)).toMatchObject({ passed: true, startedAt: at(30) });
  });

  it("isn't one that was interrupted, of another version, of a few cases, or of another command", async () => {
    await ran(10, true);
    await ran(20, null);
    await ran(21, true, { commit: BEFORE });
    await ran(22, true, { summary: { "reports-live:V1": [] } });
    await ran(23, true, { summary: { api: [] } });
    await ran(24, true, { command: "status" });
    expect(await newest()).toBe(10);
  });
});

it("the finished runs of a command come with the newest one first", async () => {
  for (const [minute, passed] of [
    [10, true],
    [20, false],
    [30, null],
    [40, true],
  ] as const) {
    await ran(minute, passed, { command: "backup" });
  }
  const minutes = (runs: readonly { readonly startedAt: Date }[]) => runs.map((run) => run.startedAt.getUTCMinutes());
  expect(minutes(await finishedRuns(database.db, "backup"))).toEqual([40, 20, 10]);
  expect(minutes(await finishedRuns(database.db, "backup", 2))).toEqual([40, 20]);
  expect(await finishedRuns(database.db, "acceptance")).toEqual([]);
});
