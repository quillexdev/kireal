import { alarmMessages, opsRuns } from "@kireal/db";
import { createTestDatabase, type TestDatabase } from "@kireal/db/testing";
import { asc, sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, inject, it, vi } from "vitest";
import type { CommandResult } from "../context.ts";
import { type Job, runJobs } from "./schedule.ts";
import { type TestContext, testContext } from "./testing.ts";

const HOUR = 3_600_000;
const BIN = process.env.PG_BIN ?? "/usr/lib/postgresql/18/bin";

let database: TestDatabase;
let test: TestContext;
/** What has been started, in this order, and when. */
let started: { readonly command: string; readonly at: number }[];
beforeEach(async () => {
  database = await createTestDatabase(inject("databaseUrl"));
  test = testContext(database);
  started = [];
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await test.stop();
  test.close();
  await database.close();
});

const job = (command: string, everyMs: number, work: () => Promise<unknown> = async () => {}): Job => ({
  command,
  everyMs,
  overdueMs: 2 * everyMs,
  async run(): Promise<CommandResult> {
    started.push({ command, at: Date.now() });
    await work();
    return { passed: true, summary: { command } };
  },
});
const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));
const names = () => started.map(({ command }) => command);
const ago = (ms: number) => new Date(Date.now() - ms);
/** A run of an earlier process. */
const past = (command: string, startedAt: Date, passed: boolean | null = true, summary: object = {}) => ({
  ...{ command, startedAt, passed, summary, commit: "c" },
});
const runs = () =>
  database.db
    .select({ command: opsRuns.command, passed: opsRuns.passed, summary: opsRuns.summary })
    .from(opsRuns)
    .orderBy(asc(opsRuns.id));
const until = (check: () => unknown) => vi.waitFor(check, { timeout: 20_000, interval: 5 });

describe("the regular jobs", () => {
  it("are all due at first, and run one after the other", async () => {
    let running = 0;
    const alone = async () => {
      expect(++running).toBe(1);
      await pause(20);
      running--;
    };
    const jobs = ["a", "b", "c"].map((command) => job(command, HOUR, alone));
    const done = runJobs(test.context, { jobs });
    await until(async () => expect(await runs()).toHaveLength(3));
    await pause(50);
    await test.stop();
    await done;
    expect(names()).toEqual(["a", "b", "c"]);
    expect(await runs()).toEqual(["a", "b", "c"].map((command) => ({ command, passed: true, summary: { command } })));
  });

  it("go on where the last process stopped", async () => {
    const begun = Date.now();
    await database.db.insert(opsRuns).values([
      past("late", ago(2 * HOUR)),
      past("late", ago(9 * HOUR)),
      past("later", ago(30 * HOUR)),
      past("done", ago(HOUR - 1_000)),
      // Only the run that passed counts.
      past("failed", ago(25 * HOUR)),
      past("failed", ago(60_000), false),
      past("failed", ago(30_000), null),
      past("another command", ago(0)),
    ]);
    const jobs = [job("late", HOUR), job("later", 24 * HOUR), job("done", HOUR), job("failed", 24 * HOUR)];
    void runJobs(test.context, { jobs });
    await until(() => expect(started).toHaveLength(4));
    expect(names()).toEqual(["later", "late", "failed", "done"]);
    const [, , failed, done] = started.map(({ at }) => at - begun);
    expect(failed).toBeLessThan(900);
    expect(done).toBeGreaterThan(990);
  });

  it("come again after their time", async () => {
    const begun = Date.now();
    void runJobs(test.context, { jobs: [job("often", 50), job("seldom", 500), job("once", HOUR)] });
    await until(() => expect(names().filter((name) => name === "seldom")).toHaveLength(3));
    for (const [command, everyMs] of [
      ["often", 50],
      ["seldom", 500],
    ] as const) {
      const times = started.filter((run) => run.command === command).map(({ at }) => at - begun);
      // A slow computer only makes them later. A timer can be a millisecond early.
      for (const [i, at] of times.entries()) expect(at).toBeGreaterThanOrEqual(i * (everyMs - 2));
    }
    expect(names().filter((name) => name === "often").length).toBeGreaterThan(6);
    expect(names().filter((name) => name === "once")).toHaveLength(1);
  });

  it("come again sooner if one run wasn't enough, also in the next process", async () => {
    let left = 3;
    const walk: Job = {
      ...job("walk", 24 * HOUR),
      async run() {
        started.push({ command: "walk", at: Date.now() });
        left--;
        // The second one also has something to complain about, and that doesn't bring it back any sooner.
        return { passed: left !== 1, summary: { unfinished: left > 0 } };
      },
    };
    await database.db
      .insert(opsRuns)
      .values([past("walk", ago(HOUR - 300), true, { unfinished: true }), past("ended", ago(HOUR - 300))]);
    void runJobs(test.context, { jobs: [walk, job("ended", 24 * HOUR)], againMs: 5 });
    await until(() => expect(started).toHaveLength(1));
    await pause(100);
    expect([names(), left]).toEqual([["walk"], 2]);
    await test.stop();

    const next = testContext(database);
    await database.db.delete(opsRuns);
    void runJobs(next.context, { jobs: [walk], againMs: 5, moreMs: 200 });
    await until(() => expect(left).toBe(0));
    await pause(300);
    await next.stop();
    next.close();
    expect(left).toBe(0);
    const [, first, second] = started.map(({ at }) => at);
    expect(Number(second) - Number(first)).toBeGreaterThan(190);
  });
});

describe("a job that fails", () => {
  it("is tried again a little later, and the others don't wait for it", async () => {
    let attempts = 0;
    const bad: Job = {
      ...job("bad", HOUR),
      async run() {
        started.push({ command: "bad", at: Date.now() });
        attempts++;
        if (attempts === 1) throw new Error("URL: https://rpc.example/v2/the-key-of-a-node");
        return { passed: attempts === 3, summary: { attempts } };
      },
    };
    void runJobs(test.context, { jobs: [bad, job("good", 100), job("other", HOUR)], againMs: 250 });
    await until(() => expect(attempts).toBe(3));
    await pause(400);
    expect(attempts).toBe(3);
    expect(names().slice(0, 3)).toEqual(["bad", "good", "other"]);
    const [first, second, third] = started.filter(({ command }) => command === "bad").map(({ at }) => at);
    expect(Number(second) - Number(first)).toBeGreaterThan(240);
    expect(Number(third) - Number(second)).toBeGreaterThan(240);
    expect(names().filter((name) => name === "good").length).toBeGreaterThan(4);

    const written = (await runs()).filter(({ command }) => command === "bad");
    expect(written).toEqual([
      { command: "bad", passed: false, summary: { error: expect.stringContaining("https://rpc.example/") } },
      { command: "bad", passed: false, summary: { attempts: 2 } },
      { command: "bad", passed: true, summary: { attempts: 3 } },
    ]);
    expect(JSON.stringify(written)).not.toContain("the-key-of-a-node");
    const failures = test.lines.filter((line) => line.startsWith("error"));
    expect(failures).toHaveLength(2);
    expect(failures[0]).toContain("job failed");
  });

  it("can rest for longer than the others", async () => {
    const failing = (command: string) => job(command, HOUR, () => Promise.reject(new Error("no")));
    void runJobs(test.context, { jobs: [{ ...failing("heavy"), againMs: HOUR }, failing("light")], againMs: 20 });
    await until(() => expect(names().filter((name) => name === "light").length).toBeGreaterThan(3));
    expect(names().filter((name) => name === "heavy")).toHaveLength(1);
  });

  it("isn't one if the process has to stop", async () => {
    const { signal } = test.context.life;
    const stopped = () => new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason)));
    const done = runJobs(test.context, { jobs: [job("long", HOUR, stopped), job("next", HOUR)] });
    await until(() => expect(names()).toEqual(["long"]));
    await test.stop();
    await done;
    expect(names()).toEqual(["long"]);
    expect(test.lines).toEqual([]);
    // The next process starts it at once.
    expect(await runs()).toMatchObject([{ command: "long", passed: false }]);
  });
});

describe("a job that hasn't passed for too long", () => {
  const alarms = () => test.lines.filter((line) => line.startsWith("error alarm"));
  const looks = { lookMs: 30, againMs: 10 * HOUR };

  it("raises an alarm once a day, even if another one hangs", async () => {
    await database.db.insert(opsRuns).values([
      past("late", ago(7 * HOUR)),
      past("late", ago(HOUR), false),
      // It counts from the first time that it was tried.
      past("never", ago(50 * HOUR), false),
      past("never", ago(HOUR), null),
      past("young", ago(47 * HOUR), false),
      past("fine", ago(47 * HOUR)),
    ]);
    const { signal } = test.context.life;
    const hang = () => new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason)));
    const daily = ["never", "young", "fine", "new"].map((command) => job(command, 24 * HOUR));
    const jobs = [job("hanging", HOUR, hang), { ...job("late", HOUR), overdueMs: 6 * HOUR }, ...daily];
    void runJobs(test.context, { jobs, ...looks });
    await until(() => expect(alarms()).toHaveLength(2));
    await pause(200);
    expect(names()).toEqual(["hanging"]);
    const [late, never, ...others] = alarms();
    expect(others).toEqual([]);
    expect(late).toMatch(/JOB_OVERDUE.*severity: 'high'.*job: 'late'.*hours: 7.*lastPassed: '20/s);
    expect(never).toMatch(/JOB_OVERDUE.*job: 'never'.*hours: 50.*lastPassed: 'never'/s);

    // Another process doesn't say it again, but the next day does.
    const next = testContext(database);
    void runJobs(next.context, { jobs: [{ ...job("late", HOUR, hang), overdueMs: 6 * HOUR }], ...looks });
    await pause(200);
    expect(next.lines).toEqual([]);
    await database.db.update(alarmMessages).set({ sentAt: sql`now() - interval '25 hours'` });
    await until(async () => expect(await test.raised()).toMatchObject([{ name: "JOB_OVERDUE", times: 4 }]));
    await pause(100);
    expect(await test.raised()).toMatchObject([{ name: "JOB_OVERDUE", times: 4 }]);
    await next.stop();
    next.close();
  });

  it("is no news while the database doesn't answer", async () => {
    void runJobs(test.context, { jobs: [job("a", HOUR)], ...looks });
    await until(async () => expect(await runs()).toMatchObject([{ command: "a", passed: true }]));
    await database.pool.query("alter table ops_runs rename to away");
    await until(() => expect(test.lines.at(-1)).toContain("warn couldn't look for jobs that are overdue"));
    expect(alarms()).toEqual([]);
  });
});

it("waits for a database that doesn't answer", async () => {
  await database.pool.query("alter table ops_runs rename to away");
  const done = runJobs(test.context, { jobs: [job("a", HOUR)], againMs: 50 });
  await until(() => expect(test.lines.length).toBeGreaterThan(1));
  expect(test.lines[0]).toContain("warn couldn't read when the jobs passed last");
  expect(started).toEqual([]);
  await database.pool.query("alter table away rename to ops_runs");
  await until(async () => expect(await runs()).toMatchObject([{ command: "a", passed: true }]));
  await test.stop();
  await done;
});

it("are the audits, the backup with its test, and the check of the index", async () => {
  vi.stubEnv("PATH", `${BIN}:${process.env.PATH}`);
  void runJobs(test.context);
  await until(async () => {
    const all = await runs();
    expect(all).toHaveLength(5);
    expect(all.every(({ passed }) => passed !== null)).toBe(true);
  });
  expect(await runs()).toMatchObject([
    // There is no indexer here.
    { command: "lock-audit", passed: false, summary: { error: "The indexer hasn't looked for locks yet" } },
    { command: "recompute-audit", passed: true, summary: { matched: 0, run: 0 } },
    { command: "backup", passed: true, summary: { kept: 1 } },
    // It always tries the backup that has just been made.
    { command: "restore-test", passed: true, summary: { different: [] } },
    { command: "index-check", passed: false, summary: { error: "The indexer hasn't looked for pools yet" } },
  ]);
});
