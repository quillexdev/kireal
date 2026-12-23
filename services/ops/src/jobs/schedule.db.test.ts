import { opsRuns } from "@kireal/db";
import { createTestDatabase, type TestDatabase } from "@kireal/db/testing";
import { asc } from "drizzle-orm";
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
  async run(): Promise<CommandResult> {
    started.push({ command, at: Date.now() });
    await work();
    return { passed: true, summary: { command } };
  },
});
const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));
const names = () => started.map(({ command }) => command);
const ago = (ms: number) => new Date(Date.now() - ms);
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
    const at = (command: string, startedAt: Date, passed: boolean | null = true) => ({
      ...{ command, startedAt, passed, commit: "c" },
    });
    await database.db.insert(opsRuns).values([
      at("late", ago(2 * HOUR)),
      at("late", ago(9 * HOUR)),
      at("later", ago(30 * HOUR)),
      at("done", ago(HOUR - 1_000)),
      // Only the run that passed counts.
      at("failed", ago(25 * HOUR)),
      at("failed", ago(60_000), false),
      at("failed", ago(30_000), null),
      at("another command", ago(0)),
    ]);
    const jobs = [job("late", HOUR), job("later", 24 * HOUR), job("done", HOUR), job("failed", 24 * HOUR)];
    const begun = Date.now();
    void runJobs(test.context, { jobs });
    await until(() => expect(started).toHaveLength(4));
    expect(names()).toEqual(["later", "late", "failed", "done"]);
    const [, , failed, done] = started.map(({ at }) => at - begun);
    expect(failed).toBeLessThan(900);
    expect(done).toBeGreaterThan(900);
  });

  it("come again after their time", async () => {
    void runJobs(test.context, { jobs: [job("often", 60), job("seldom", 200), job("once", HOUR)] });
    await until(() => expect(names().filter((name) => name === "seldom")).toHaveLength(4));
    for (const [command, everyMs] of [
      ["often", 60],
      ["seldom", 200],
    ] as const) {
      const times = started.filter((run) => run.command === command).map(({ at }) => at);
      // The time counts from before the run is written down, and that doesn't always take equally long.
      for (const [i, at] of times.slice(1).entries()) expect(at - (times[i] as number)).toBeGreaterThan(everyMs / 2);
    }
    expect(names().filter((name) => name === "often").length).toBeGreaterThan(6);
    expect(names().filter((name) => name === "once")).toHaveLength(1);
  });
});

describe("a job that fails", () => {
  it("is tried again a little later, and the others don't wait for it", async () => {
    let attempts = 0;
    const bad: Job = {
      command: "bad",
      everyMs: HOUR,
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

it("are the audits and the backup", async () => {
  vi.stubEnv("PATH", `${BIN}:${process.env.PATH}`);
  void runJobs(test.context);
  await until(async () => {
    const all = await runs();
    expect(all).toHaveLength(3);
    expect(all.every(({ passed }) => passed !== null)).toBe(true);
  });
  expect(await runs()).toMatchObject([
    // There is no indexer here.
    { command: "lock-audit", passed: false, summary: { error: "The indexer hasn't looked for locks yet" } },
    { command: "recompute-audit", passed: true, summary: { matched: 0, run: 0 } },
    { command: "backup", passed: true, summary: { kept: 1 } },
  ]);
});
