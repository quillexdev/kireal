import { spawn } from "node:child_process";
import { once } from "node:events";
import { setTimeout as sleep } from "node:timers/promises";
import { createTestDatabase } from "@kireal/db/testing";
import type { Address, Hex } from "@kireal/engine";
import type { Job, PgBoss } from "pg-boss";
import { describe, expect, inject, it, type TestContext, vi } from "vitest";
import type { Log } from "./log.ts";
import { jobKey, migrateQueue, openQueue, REPORT_QUEUE, type ReportJob, type ReportOutcome } from "./queue.ts";

const address = (n: number) => `0x${n.toString(16).padStart(40, "0")}` as Address;
const JOB: ReportJob = { token: address(1), quote: "ETH" };
const DONE: ReportOutcome = { hash: `0x${"ab".repeat(32)}` as Hex };
/** What the reporter passes to `work`. */
const LIKE_THE_REPORTER = { localConcurrency: 4, pollingIntervalSeconds: 1, notifyPollingIntervalSeconds: 5 };
const never = () => new Promise<never>(() => {});
/** Killed workers are only noticed by their silence, so some of these need a while. */
const SOON = { timeout: 40_000, interval: 50 };

/** An empty database, and queues in it that are closed when the test ends. */
async function setup({ onTestFinished }: TestContext, { created = true } = {}) {
  const { url, pool, close } = await createTestDatabase(inject("databaseUrl"), { migrated: false });
  const opened: PgBoss[] = [];
  onTestFinished(async () => {
    await Promise.all(opened.map((queue) => queue.stop({ graceful: false })));
    await close();
  });
  const warnings: unknown[] = [];
  const log = { warn: (line: unknown) => warnings.push(line) } as unknown as Log;
  const migrate = () => migrateQueue(url, { name: "migrate", log, max: 1 });
  const open = async (role: "send" | "work") => {
    const queue = await openQueue(url, { name: role, log, role });
    opened.push(queue);
    return queue;
  };
  if (created) await migrate();
  return { url, pool, warnings, migrate, open };
}
/** Asks for a report. Null means that there already is a job for it. */
const send = (queue: PgBoss, job: ReportJob = JOB) => queue.send(REPORT_QUEUE, job, { singletonKey: jobKey(job) });
const find = async (queue: PgBoss, id: string | null) =>
  (await queue.findJobs<ReportJob>(REPORT_QUEUE, { where: { id: String(id) } }))[0];
const finished = (queue: PgBoss, id: string | null) =>
  vi.waitFor(async () => expect((await find(queue, id))?.state).toBe("completed"), SOON);
const work = (
  queue: PgBoss,
  make: (job: Job<ReportJob>) => Promise<ReportOutcome>,
  options: Partial<typeof LIKE_THE_REPORTER> = {},
) =>
  queue.work<ReportJob, ReportOutcome>(REPORT_QUEUE, { ...LIKE_THE_REPORTER, ...options }, async ([job]) => {
    if (!job) throw new Error("The queue sent no job");
    return make(job);
  });

describe.concurrent("the queue", () => {
  it("can be migrated again and again, which only updates its settings", async (context) => {
    const { migrate, open, warnings } = await setup(context);
    const sender = await open("send");
    const id = await send(sender);
    const settings = {
      policy: "exclusive",
      notify: true,
      heartbeatSeconds: 10,
      expireInSeconds: 120,
      retryLimit: 2,
      retentionSeconds: 86_400,
      deleteAfterSeconds: 86_400,
    };
    expect(await sender.getQueue(REPORT_QUEUE)).toMatchObject(settings);
    // An older version had other settings.
    await sender.updateQueue(REPORT_QUEUE, { retryLimit: 9, retentionSeconds: 60, heartbeatSeconds: 30 });
    await migrate();
    await migrate();
    expect(await sender.getQueue(REPORT_QUEUE)).toMatchObject(settings);
    expect(await find(sender, id)).toMatchObject({ state: "created", data: JOB });
    expect(await send(sender)).toBeNull();
    expect(warnings).toEqual([]);
  });

  it("is waited for until the API's deployment has created it", async (context) => {
    const { migrate, open, warnings } = await setup(context, { created: false });
    let ready = 0;
    const opening = (["send", "work"] as const).map(async (role) => {
      const queue = await open(role);
      ready++;
      return queue;
    });
    await sleep(2_000);
    expect(ready).toBe(0);
    await migrate();
    const [sender, worker] = (await Promise.all(opening)) as [PgBoss, PgBoss];
    // Each says once that it waits.
    expect(warnings).toHaveLength(2);
    await work(worker, async () => DONE);
    await finished(sender, await send(sender));
  });

  it("has one job for a token and an asset while it waits or runs, and takes a new one afterwards", async (context) => {
    const { open } = await setup(context);
    const senders = await Promise.all([open("send"), open("send")]);
    const [sender] = senders;
    const atOnce = await Promise.all(Array.from({ length: 20 }, (_, i) => send(senders[i % 2] as PgBoss)));
    const [id, ...others] = atOnce.filter((one) => one !== null);
    expect(id).toBeDefined();
    expect(others).toEqual([]);
    expect(await send(sender, { ...JOB, quote: "USDG" })).not.toBeNull();
    expect(await send(sender, { ...JOB, token: address(2) })).not.toBeNull();

    const worker = await open("work");
    let finish = () => {};
    const gate = new Promise<void>((done) => {
      finish = done;
    });
    await work(worker, async () => gate.then(() => DONE));
    await vi.waitFor(async () => expect((await find(sender, id ?? null))?.state).toBe("active"), SOON);
    expect(await send(sender)).toBeNull();
    finish();
    await finished(sender, id ?? null);
    const next = await send(sender);
    expect(next).not.toBeNull();
    expect(next).not.toBe(id);
  });

  it("keeps what a job said, also if it says that there can't be a report", async (context) => {
    const { open } = await setup(context);
    const [sender, worker] = await Promise.all([open("send"), open("work")]);
    const refusal: ReportOutcome = { error: { code: "NO_POOLS", detail: { quote: "USDG", v2Pair: null } } };
    let made = 0;
    await work(worker, async ({ data }) => {
      made++;
      return data.quote === "ETH" ? DONE : refusal;
    });
    const [eth, usdg] = [await send(sender), await send(sender, { ...JOB, quote: "USDG" })];
    await Promise.all([finished(sender, eth), finished(sender, usdg)]);
    expect(await find(sender, eth)).toMatchObject({ data: JOB, output: DONE, retryCount: 0 });
    // A refusal is an answer. Nobody makes it a second time.
    expect(await find(sender, usdg)).toMatchObject({ output: refusal, retryCount: 0 });
    expect(made).toBe(2);
  });

  it("wakes up a waiting worker, which doesn't have to look for jobs all the time", async (context) => {
    const { open } = await setup(context);
    const [sender, worker] = await Promise.all([open("send"), open("work")]);
    await work(worker, async () => DONE, { pollingIntervalSeconds: 60, notifyPollingIntervalSeconds: 60 });
    await sleep(1_000);
    const started = performance.now();
    await finished(sender, await send(sender));
    expect(performance.now() - started).toBeLessThan(10_000);
  });

  it("lets a worker that stops finish its job", async (context) => {
    const { open } = await setup(context);
    const [sender, first, second] = await Promise.all([open("send"), open("work"), open("work")]);
    const made: string[] = [];
    const by = (name: string) => async () => {
      made.push(name);
      await sleep(2_000);
      return DONE;
    };
    await work(first, by("first"));
    const id = await send(sender);
    await vi.waitFor(() => expect(made).toEqual(["first"]), SOON);
    await work(second, by("second"));
    await first.stop({ graceful: true, timeout: 20_000 });
    expect(await find(sender, id)).toMatchObject({ state: "completed", output: DONE, retryCount: 0 });
    expect(made).toEqual(["first"]);
  });

  it("gives the job of a worker that couldn't finish to the next one", async (context) => {
    const { open } = await setup(context);
    const [sender, first, second] = await Promise.all([open("send"), open("work"), open("work")]);
    const made: [string, string][] = [];
    await work(first, async ({ id }) => {
      made.push(["first", id]);
      return never();
    });
    const id = await send(sender);
    await vi.waitFor(() => expect(made).toHaveLength(1), SOON);
    await first.stop({ graceful: true, timeout: 1_000 });
    // It's still the same request, so there can't be another one.
    expect(await send(sender)).toBeNull();
    await work(second, async (job) => {
      made.push(["second", job.id]);
      return DONE;
    });
    await finished(sender, id);
    expect(made).toEqual([
      ["first", id],
      ["second", id],
    ]);
    expect(await find(sender, id)).toMatchObject({ output: DONE, retryCount: 1 });
  });

  it("gives the job of a worker that was killed to the next one", async (context) => {
    const { url, open } = await setup(context);
    const sender = await open("send");
    const id = await send(sender);
    const module = JSON.stringify(new URL("./queue.ts", import.meta.url).href);
    const doomed = spawn(process.execPath, [
      "--no-warnings",
      "--input-type=module",
      "--eval",
      `import { openQueue, REPORT_QUEUE } from ${module};
       const queue = await openQueue(${JSON.stringify(url)}, { name: "doomed", log: console, role: "work" });
       await queue.work(REPORT_QUEUE, ${JSON.stringify(LIKE_THE_REPORTER)}, ([job]) => {
         console.log("working on " + job.id);
         return new Promise(() => {});
       });`,
    ]);
    context.onTestFinished(() => void doomed.kill("SIGKILL"));
    const [said] = await once(doomed.stdout, "data");
    expect(String(said)).toBe(`working on ${id}\n`);

    const next = await open("work");
    const made: string[] = [];
    await work(next, async (job) => {
      made.push(job.id);
      return DONE;
    });
    // It's alive, so its job stays where it is.
    await sleep(2_000);
    expect(made).toEqual([]);
    doomed.kill("SIGKILL");
    await finished(sender, id);
    expect(made).toEqual([id]);
    expect(await find(sender, id)).toMatchObject({ output: DONE, retryCount: 1 });
  });

  it("gives up a job after it has lost three workers, and is free for a new one", async (context) => {
    const { open } = await setup(context);
    const sender = await open("send");
    const id = await send(sender);
    for (let round = 0; round < 3; round++) {
      const worker = await open("work");
      const made: string[] = [];
      await work(worker, async (job) => {
        made.push(job.id);
        return never();
      });
      await vi.waitFor(() => expect(made).toEqual([id]), SOON);
      await worker.stop({ graceful: true, timeout: 1_000 });
    }
    expect(await find(sender, id)).toMatchObject({ state: "failed" });
    const next = await send(sender);
    expect(next).not.toBeNull();
    const worker = await open("work");
    const made: string[] = [];
    await work(worker, async (job) => {
      made.push(job.id);
      return DONE;
    });
    await finished(sender, next);
    expect(made).toEqual([next]);
  });

  it("never has a job made twice, by however many workers and for however long", async (context) => {
    const { open, warnings } = await setup(context);
    const [sender, ...workers] = await Promise.all([open("send"), ...Array.from({ length: 4 }, () => open("work"))]);
    // The first one takes longer than a worker may be silent.
    const LONG = address(1_000);
    const running = new Set<string>();
    const twice: string[] = [];
    const made: string[] = [];
    const makers = new Set<number>();
    for (const [n, worker] of workers.entries()) {
      await work(worker, async ({ id, data }) => {
        if (running.has(jobKey(data))) twice.push(jobKey(data));
        running.add(jobKey(data));
        await sleep(data.token === LONG ? 18_000 : 50);
        running.delete(jobKey(data));
        made.push(id);
        makers.add(n);
        return DONE;
      });
    }
    const long = await send(sender as PgBoss, { token: LONG, quote: "ETH" });
    const wanted = await Promise.all(
      Array.from({ length: 300 }, (_, i) =>
        send(sender as PgBoss, { token: address(1 + (i % 50)), quote: i % 2 === 0 ? "ETH" : "USDG" }),
      ),
    );
    const ids = [long, ...wanted].filter((id) => id !== null);
    expect(ids.length).toBeGreaterThanOrEqual(51);
    await vi.waitFor(() => expect(made.length).toBeGreaterThanOrEqual(ids.length), SOON);
    expect(made.toSorted()).toEqual(ids.toSorted());
    expect(twice).toEqual([]);
    expect(makers.size).toBeGreaterThan(1);
    expect(warnings).toEqual([]);
  });

  it("makes a request however long the reporter was gone", async (context) => {
    const { pool, open } = await setup(context);
    const sender = await open("send");
    const id = await send(sender);
    // An hour passes, for the request and for the clean-up.
    const earlier = (...columns: string[]) => columns.map((c) => `${c} = ${c} - interval '1 hour'`).join();
    await pool.query(`update pgboss.job set ${earlier("created_on", "start_after", "keep_until")}`);
    await pool.query(`update pgboss.queue set ${earlier("maintain_on", "monitor_on")}`);
    const made: string[] = [];
    await work(await open("work"), async (job) => {
      made.push(job.id);
      return DONE;
    });
    await finished(sender, id);
    expect(made).toEqual([id]);
  });
});
