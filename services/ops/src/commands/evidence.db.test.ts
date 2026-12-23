import { opsRuns } from "@kireal/db";
import { createTestDatabase, type TestDatabase } from "@kireal/db/testing";
import { afterEach, beforeEach, describe, expect, inject, it, vi } from "vitest";
import { evidenceSchema } from "../autopilot/gate.ts";
import { recorded } from "../context.ts";
import { type TestContext, testContext } from "../jobs/testing.ts";
import { evidence } from "./evidence.ts";

const [HERE, BEFORE] = ["c".repeat(40), "b".repeat(40)] as const;
const at = (minute: number) => new Date(Date.UTC(2027, 0, 10, 0, minute));
const case_ = (passed: boolean) => ({ id: "X1", title: "A case", passed, detail: "", ms: 1 });

let database: TestDatabase;
let test: TestContext;
let printed: string[];
beforeEach(async () => {
  database = await createTestDatabase(inject("databaseUrl"));
  test = testContext(database, { APP_ENV: "rehearsal" });
  printed = [];
  vi.spyOn(console, "log").mockImplementation((text: string) => void printed.push(text));
});
afterEach(async () => {
  vi.restoreAllMocks();
  test.close();
  await database.close();
});

type Changes = Partial<typeof opsRuns.$inferInsert>;
/** Stores a run that began in this minute and took ten. Without a result, it was interrupted. Returns its ID. */
async function ran(minute: number, passed: boolean | null, summary: Changes["summary"], changes: Changes = {}) {
  const run = { command: "acceptance", commit: HERE, passed, summary, startedAt: at(minute), ...changes };
  const finishedAt = passed === null ? null : at(minute + 10);
  const [row] = await database.db
    .insert(opsRuns)
    .values({ finishedAt, ...run })
    .returning({ id: opsRuns.id });
  return row?.id as number;
}
const all = (minute: number, passed = true, changes: Changes = {}) =>
  ran(minute, passed, { all: [case_(passed)] }, changes);
const backup = (minute: number, name: string, changes: Changes = {}) =>
  ran(minute, true, { name, rows: {} }, { command: "backup", ...changes });
const restore = (minute: number, name: string, changes: Changes = {}) =>
  ran(minute, true, { name, rows: {} }, { command: "restore-test", ...changes });

/** Three whole runs at 100, 200 and 300, and a backup that was restored. */
async function goodRuns(): Promise<{ readonly suites: number[]; readonly backups: number[] }> {
  const suites = [await all(100), await all(200), await all(300)];
  return { suites, backups: [await backup(310, "A"), await restore(320, "A")] };
}
/** What the command prints, and what it says at the end. */
async function look() {
  printed = [];
  const { passed, summary } = await evidence(test.context, []);
  const [text = ""] = printed;
  const { commit, items } = JSON.parse(text);
  expect({ commit, items }).toEqual(summary);
  expect(commit).toBe(HERE);
  return { passed, items: evidenceSchema.shape.items.partial().parse(items) };
}

describe("the evidence of the rehearsal", () => {
  it("names the last three runs of all suites, the newest backup, and the test that restored it", async () => {
    await all(10, false);
    const { suites, backups } = await goodRuns();
    const { passed, items } = await look();
    expect(passed).toBe(true);
    expect(Object.keys(items)).toEqual(["rehearsal", "backup"]);
    const time = (minute: number) => ({
      startedAt: at(minute).toISOString(),
      finishedAt: at(minute + 10).toISOString(),
    });
    expect(items.rehearsal).toMatchObject({
      passed: true,
      runs: [100, 200, 300].map((minute, i) => ({ id: suites[i], commit: HERE, ...time(minute) })),
    });
    expect(items.backup).toMatchObject({
      passed: true,
      runs: [310, 320].map((minute, i) => ({ id: backups[i], commit: HERE, ...time(minute) })),
    });
  });

  it.each<[string, () => Promise<unknown>, string]>([
    ["a failed run", () => all(250, false), "1 of 3 in a row have passed for this version. Run 6 failed"],
    ["one that ended with an error", () => ran(250, false, { args: ["all"], error: "No node" }), "Run 6 failed"],
    [
      "an interrupted one",
      () => ran(250, null, { args: ["all"] }),
      "1 of 3 in a row have passed for this version. Run 6",
    ],
    ["one that still goes on", () => ran(350, null, { args: ["faults", "all"] }), "0 of 3 in a row"],
    ["one of another version", () => all(250, true, { commit: BEFORE }), "Run 6 was about another version"],
    ["a suite that failed on the way and passed later", () => ran(205, false, { web: [case_(false)] }), "in run 6"],
    ["a suite that failed alone", () => ran(260, false, { "web:W5": [case_(false)] }), "in run 6"],
    ["a suite that ended with an error", () => ran(260, false, { error: "The API is away" }), "in run 6"],
  ])("isn't there with %s in between", async (_, happen, reason) => {
    await goodRuns();
    await happen();
    const { passed, items } = await look();
    expect(passed).toBe(false);
    expect(items.rehearsal).toMatchObject({ passed: false, detail: expect.stringContaining(reason) });
    expect(items.rehearsal?.runs).toBeUndefined();
    expect(items.backup?.passed).toBe(true);
  });

  it("isn't disturbed by what says nothing about a suite", async () => {
    const { suites } = await goodRuns();
    // The suite "faults" kills the autopilot in the middle of suites that this has started.
    await ran(150, null, {});
    await ran(250, true, { "all:Y1": [case_(true)] });
    await ran(251, null, { args: ["web:W5"] });
    await ran(252, false, { args: ["12"], error: "No such report" }, { command: "correct" });
    await ran(320, false, { faults: [case_(false)] });
    await ran(90, false, { web: [case_(false)] });
    const { items } = await look();
    expect(items.rehearsal?.runs?.map(({ id }) => id)).toEqual(suites);
  });

  it("counts how many runs are still missing", async () => {
    await backup(1, "A");
    await restore(2, "A");
    for (const n of [0, 1, 2]) {
      const { passed, items } = await look();
      expect(passed).toBe(false);
      expect(items.rehearsal?.detail).toBe(`${n} of 3 in a row have passed for this version. There is no older run`);
      await all(100 * (n + 1));
    }
    expect((await look()).passed).toBe(true);
  });

  it.each<[string, () => Promise<unknown>, string]>([
    ["no backup", async () => {}, "There is no backup yet"],
    ["one that nobody has restored", () => backup(310, "A"), "No backup has been restored yet"],
    [
      "a newer one that failed",
      () => both().then(() => backup(330, "B", { passed: false })),
      "backup failed, in run 6",
    ],
    ["one that came back different", () => both({ passed: false }), "restore a backup failed, in run 5"],
    ["one that isn't known here", () => backup(310, "B").then(() => restore(320, "A")), "Run 5 has restored a backup"],
    ["one of another version", () => both({}, { commit: BEFORE }), "Runs 4 and 5 weren't both"],
    ["a test by another version", () => both({ commit: BEFORE }), "Runs 4 and 5 weren't both"],
  ])("needs a backup that was restored, and not %s", async (_, happen, reason) => {
    for (const minute of [100, 200, 300]) await all(minute);
    await happen();
    const { passed, items } = await look();
    expect({ passed, rehearsal: items.rehearsal?.passed }).toEqual({ passed: false, rehearsal: true });
    expect(items.backup).toMatchObject({ passed: false, detail: expect.stringContaining(reason) });
  });
  async function both(changesOfTest: Changes = {}, changesOfBackup: Changes = {}): Promise<void> {
    await backup(310, "A", changesOfBackup);
    await restore(320, "A", changesOfTest);
  }

  it("goes on counting while a daily backup waits for its own test", async () => {
    await goodRuns();
    await backup(400, "B");
    expect((await look()).items.backup).toMatchObject({ passed: true, runs: [{ id: 4 }, { id: 5 }] });
  });
});

describe("the evidence of production", () => {
  beforeEach(() => {
    test.close();
    test = testContext(database, { APP_ENV: "production" });
  });
  const live = (minute: number, passed: boolean, changes: Changes = {}) =>
    ran(minute, passed, { api: [], "reports-live": [case_(passed), case_(true)] }, changes);

  it("is the newest run with real tokens, whether it has passed or not", async () => {
    expect((await look()).items).toEqual({ live: { passed: false, detail: expect.stringContaining("hasn't run") } });
    const id = await live(100, true);
    await live(200, false, { commit: BEFORE });
    const { passed, items } = await look();
    expect(passed).toBe(true);
    expect(items.live).toMatchObject({ detail: "All 2 checks with real tokens passed on 2027-01-10", runs: [{ id }] });
    await live(300, false);
    const later = await look();
    expect(later.passed).toBe(false);
    expect(later.items.live).toEqual({ passed: false, detail: expect.stringContaining("in run 3") });
  });
});

it("staging has nothing to say about this", async () => {
  test.close();
  test = testContext(database);
  await expect(evidence(test.context, [])).rejects.toThrow("Ask in the rehearsal and in production");
});

describe("the record of a run", () => {
  const rows = () => database.db.select().from(opsRuns);

  it("says what the run was asked to do until it has a result, but never the key of a node", async () => {
    const args = ["all", "https://rpc.example/v2/the-key-of-a-node"];
    const kept = { args: ["all", "https://rpc.example/[removed]"] };
    const run = async () => {
      // If the process is killed now, this is all that stays.
      expect(await rows()).toMatchObject([{ command: "acceptance", passed: null, summary: kept }]);
      throw new Error("URL: https://rpc.example/v2/the-key-of-a-node");
    };
    await expect(recorded(test.context, "acceptance", run, args)).rejects.toThrow("URL");
    expect(await rows()).toMatchObject([{ passed: false, summary: { ...kept, error: expect.any(String) } }]);
    await recorded(test.context, "acceptance", async () => ({ passed: true, summary: { all: [] } }), args);
    expect((await rows())[1]).toMatchObject({ passed: true, summary: { all: [] } });
    expect((await rows())[1]?.summary).toEqual({ all: [] });
    expect(JSON.stringify(await rows())).not.toContain("the-key-of-a-node");
  });
});
