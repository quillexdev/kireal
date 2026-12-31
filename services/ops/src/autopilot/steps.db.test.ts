import { launchSteps } from "@kireal/db";
import { createTestDatabase, type TestDatabase } from "@kireal/db/testing";
import type { Address } from "@kireal/engine";
import type { Log } from "@kireal/service-shared/log";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, inject, it, vi } from "vitest";
import { type Attempt, type Detail, Machine, type MachineTools, reasonOf, type Step } from "./steps.ts";

const FIRST = "1".repeat(40);
const SECOND = "2".repeat(40);
const [TREASURY, NEW_TREASURY] = [`0x${"7".repeat(40)}`, `0x${"8".repeat(40)}`] as [Address, Address];
const POLL_MS = 20;

let database: TestDatabase;
beforeEach(async () => {
  database = await createTestDatabase(inject("databaseUrl"));
});
afterEach(() => database.close());

const log = { info() {}, warn() {}, error() {} } as unknown as Log;
const step = (id: string, run: Step["run"], rest: Partial<Step> = {}): Step => ({
  id,
  attempts: 3,
  everyCommit: false,
  run,
  ...rest,
});

/** One process of the autopilot. `kill` ends it as a deployment does. */
async function start(steps: readonly Step[], commit = FIRST, rest: Partial<MachineTools> = {}) {
  const controller = new AbortController();
  const changed = vi.fn(async () => {});
  const life = { signal: controller.signal };
  const raise = vi.fn(async () => true);
  const tools = { alarms: { raise }, db: database.db, log, life, commit, treasury: TREASURY, changed };
  const machine = new Machine(steps, { ...tools, pollMs: POLL_MS, pauseMs: 1, ...rest });
  await machine.load();
  await machine.renew();
  return { machine, changed, raise, kill: () => controller.abort(new Error("SIGTERM")) };
}
const stored = async (id: string) =>
  (await database.db.select().from(launchSteps).where(eq(launchSteps.id, id)))[0] as typeof launchSteps.$inferSelect & {
    readonly detail: Detail;
  };
const update = (id: string, changes: Partial<typeof launchSteps.$inferInsert>) =>
  database.db.update(launchSteps).set(changes).where(eq(launchSteps.id, id));
const someTime = () => new Promise((done) => setTimeout(done, 5 * POLL_MS));

describe("a step", () => {
  it("runs once, and stays done in the next process", async () => {
    const run = vi.fn(async ({ keep }: Attempt) => keep({ note: "All good", tx: "0xab", block: 7n }));
    const { machine, changed } = await start([step("T1", run)]);
    expect(machine.views).toEqual([{ id: "T1", state: "pending", tx: null, note: null, at: null }]);
    await machine.finish("T1");
    await machine.finish("T1");
    expect(run).toHaveBeenCalledTimes(1);
    expect(await stored("T1")).toMatchObject({
      state: "done",
      attempt: 0,
      detail: { note: "All good", tx: "0xab", block: "7", commit: FIRST, treasury: TREASURY },
    });
    // Running, what it kept, and done.
    expect(changed).toHaveBeenCalledTimes(3);

    const next = await start([step("T1", run)]);
    await next.machine.finish("T1");
    expect(run).toHaveBeenCalledTimes(1);
    const { finishedAt } = await stored("T1");
    expect(next.machine.views).toEqual([
      { id: "T1", state: "done", tx: "0xab", note: "All good", at: Math.floor(Number(finishedAt) / 1_000) },
    ]);
  });

  it("goes on where a stopped process was, and that isn't a failure", async () => {
    const seen: unknown[] = [];
    const run = async (attempt: Attempt) => {
      seen.push(attempt.detail.count);
      await attempt.keep({ count: Number(attempt.detail.count ?? 0) + 1 });
      if (attempt.detail.count !== 3) await attempt.wait("Waiting for something", 60_000);
    };
    let first: Date | null = null;
    for (let i = 0; i < 2; i++) {
      const { machine, kill } = await start([step("T7", run)]);
      const end = machine.finish("T7");
      await vi.waitFor(async () => expect(machine.stateOf("T7")).toBe("waiting"));
      expect(machine.views[0]).toMatchObject({ state: "waiting", note: "Waiting for something" });
      kill();
      await expect(end).rejects.toThrow("SIGTERM");
      const row = await stored("T7");
      expect(row).toMatchObject({ state: "waiting", attempt: 0 });
      first ??= row.startedAt;
      expect(row.startedAt).toEqual(first);
    }
    const { machine } = await start([step("T7", run)]);
    await machine.finish("T7");
    expect(seen).toEqual([undefined, 1, 2]);
    expect(await stored("T7")).toMatchObject({ state: "done", attempt: 0, startedAt: first });
  });

  it("hasn't failed if it ends with some other error because its process stops", async () => {
    const run = async (): Promise<void> => {
      kill();
      throw new Error("The connection broke");
    };
    const { machine, kill } = await start([step("T6", run, { attempts: 1 })]);
    await expect(machine.finish("T6")).rejects.toThrow("SIGTERM");
    expect(await stored("T6")).toMatchObject({ state: "running", attempt: 0 });
  });

  it("doesn't begin any more if its process stops during the one before it", async () => {
    const [first, second] = [vi.fn(async () => kill()), vi.fn(async () => {})];
    const { machine, kill } = await start([step("T2", first), step("T3", second)]);
    await machine.finish("T2");
    await expect(machine.finish("T3")).rejects.toThrow("SIGTERM");
    expect((await stored("T2")).state).toBe("done");
    expect(second).not.toHaveBeenCalled();
    expect(machine.stateOf("T3")).toBe("pending");
  });

  it("tries again, then waits for an agent, and starts from nothing when one has reset it", async () => {
    let isBroken = true;
    const seen: Detail[] = [];
    const run = vi.fn(async ({ detail, keep }: Attempt) => {
      seen.push(detail);
      await keep({ tries: Number(detail.tries ?? 0) + 1, place: "block 7" });
      if (isBroken) throw new Error("https://key@node.example/secret refused it\nwith many more words");
    });
    const steps = [step("T2", run, { keeps: ["place"] })];
    const { machine } = await start(steps);
    const end = machine.finish("T2");
    await vi.waitFor(async () => expect((await stored("T2")).state).toBe("needs_agent"));
    expect(run).toHaveBeenCalledTimes(3);
    const { attempt, detail } = await stored("T2");
    expect({ attempt, detail }).toMatchObject({ attempt: 3, detail: { tries: 3, place: "block 7" } });
    expect(detail.note).toMatch(/refused it$/);
    expect(detail.note).not.toMatch(/secret|key@/);
    // Nothing happens by itself, not even in another process.
    await someTime();
    expect(run).toHaveBeenCalledTimes(3);
    expect((await start(steps)).machine.stateOf("T2")).toBe("needs_agent");

    isBroken = false;
    // Whoever resets it may leave everything else as it was.
    await update("T2", { state: "pending" });
    await end;
    // What the step had counted is about the attempts that failed. Only what lasts is still there.
    expect(seen[3]).toEqual({ place: "block 7", commit: FIRST, treasury: TREASURY });
    expect(await stored("T2")).toMatchObject({ state: "done", attempt: 0, detail: { tries: 1, place: "block 7" } });
    expect(machine.views[0]?.note).toBeNull();
  });

  it("says that it needs an agent when it stops, and then once a day, but not after every restart", async () => {
    const run = async () => {
      throw new Error("It broke");
    };
    const steps = [step("T7", run, { attempts: 1 })];
    const alarm = ["AUTOPILOT_STOPPED", { step: "T7", note: "It broke" }, "T7"];
    const first = await start(steps);
    first.machine.finish("T7").catch(() => {});
    await vi.waitFor(async () => expect((await stored("T7")).detail.toldAt).toBeDefined());
    await someTime();
    expect(first.raise.mock.calls).toEqual([alarm]);
    first.kill();

    const second = await start(steps);
    second.machine.finish("T7").catch(() => {});
    await someTime();
    expect(second.raise).not.toHaveBeenCalled();
    second.kill();

    // The second one is what a clock that was wrong once can leave behind.
    for (const days of [-1, 400]) {
      const { detail } = await stored("T7");
      await update("T7", { detail: { ...detail, toldAt: new Date(Date.now() + days * 24 * 3_600_000).toISOString() } });
      const third = await start(steps);
      third.machine.finish("T7").catch(() => {});
      await vi.waitFor(() => expect(third.raise.mock.calls).toEqual([alarm]));
      third.kill();
    }

    const fourth = await start(steps, FIRST, { remindMs: 3 * POLL_MS });
    fourth.machine.finish("T7").catch(() => {});
    await vi.waitFor(() => expect(fourth.raise.mock.calls).toEqual([alarm, alarm, alarm]));
    fourth.kill();
  });

  it("says so again after a pause if the webhook didn't take the message", async () => {
    const run = async () => {
      throw new Error("It broke");
    };
    const pauseMs = 3 * POLL_MS;
    const tries: number[] = [];
    const raise = async () => tries.push(performance.now()) > 2;
    const { machine, kill } = await start([step("T7", run, { attempts: 1 })], FIRST, { alarms: { raise }, pauseMs });
    machine.finish("T7").catch(() => {});
    await vi.waitFor(() => expect(tries).toHaveLength(2));
    expect((await stored("T7")).detail.toldAt).toBeUndefined();
    await vi.waitFor(async () => expect((await stored("T7")).detail.toldAt).toBeDefined());
    await someTime();
    expect(tries).toHaveLength(3);
    const [first = 0, second = 0] = tries;
    expect(second - first).toBeGreaterThan(pauseMs - 2);
    kill();
  });

  it("notices a reset that comes while it still says that it needs an agent", async () => {
    let isBroken = true;
    const run = async () => {
      if (isBroken) throw new Error("It broke");
    };
    const raise = async () => {
      isBroken = false;
      await update("T6", { state: "pending", attempt: 0, detail: {} });
      return true;
    };
    const { machine } = await start([step("T6", run, { attempts: 1 })], FIRST, { alarms: { raise } });
    await machine.finish("T6");
    expect(await stored("T6")).toMatchObject({ state: "done", attempt: 0, detail: { commit: FIRST } });
  });

  it("isn't done before that is written down", async () => {
    const run = vi.fn(async () => void (await database.pool.query("alter table launch_steps rename to gone")));
    const { machine } = await start([step("T1", run)]);
    let isOver = false;
    const end = machine.finish("T1").then(() => {
      isOver = true;
    });
    await vi.waitFor(() => expect(run).toHaveBeenCalled());
    await someTime();
    expect(isOver).toBe(false);
    await database.pool.query("alter table gone rename to launch_steps");
    await end;
    expect(run).toHaveBeenCalledTimes(1);
    expect((await stored("T1")).state).toBe("done");
  });

  it("can run once more, for example because the funds are used up", async () => {
    const run = vi.fn(async ({ keep }: Attempt) => keep({ note: "Enough" }));
    const { machine } = await start([step("T1", run)]);
    await machine.finish("T1");
    await machine.again("T1");
    expect(run).toHaveBeenCalledTimes(2);
    expect((await stored("T1")).state).toBe("done");
  });
});

describe("a new commit", () => {
  it("starts from nothing what isn't done, and what only counts for one commit", async () => {
    const run = vi.fn(async ({ detail, keep }: Attempt) => {
      if (detail.fails) throw new Error("no");
      await keep({ note: "ok", tx: "0xab" });
    });
    const steps = [
      step("T1", run),
      step("T2", run, { everyCommit: true, keeps: ["tx"] }),
      step("T3", run, { everyCommit: true }),
      step("T5", run, { attempts: 1, keeps: ["count"] }),
      step("T6", run),
    ];
    const detail = { fails: true, count: 4, failures: 9, commit: FIRST };
    await database.db.insert(launchSteps).values({ id: "T5", state: "pending", detail });
    const { machine, kill } = await start(steps);
    for (const id of ["T1", "T2", "T3"]) await machine.finish(id);
    const stuck = machine.finish("T5").catch(() => {});
    await vi.waitFor(() => expect(machine.stateOf("T5")).toBe("needs_agent"));
    kill();
    await stuck;

    const same = await start(steps);
    expect(same.machine.views.map(({ state }) => state)).toEqual(["done", "done", "done", "needs_agent", "pending"]);
    const next = await start(steps, SECOND);
    expect(next.machine.views.map(({ state }) => state)).toEqual(["done", "pending", "pending", "pending", "pending"]);
    // Only what lasts is still there, and nothing about the attempts with the old version.
    const now = { commit: SECOND, treasury: TREASURY };
    expect(next.machine.detailOf("T2")).toEqual({ tx: "0xab", ...now });
    expect(next.machine.detailOf("T3")).toEqual(now);
    expect(next.machine.detailOf("T5")).toEqual({ count: 4, ...now });
    expect(await stored("T5")).toMatchObject({ state: "pending", attempt: 0, startedAt: null });
    // This one has never begun.
    expect(await stored("T6")).toBeUndefined();
  });

  it("also starts from nothing what somebody has reset without the autopilot seeing it", async () => {
    const left = { suites: ["reports", "locks"], commit: FIRST };
    await database.db.insert(launchSteps).values({ id: "T6", state: "pending", attempt: 2, detail: left });
    const seen: unknown[] = [];
    const run = async ({ detail }: Attempt) => {
      seen.push(detail.suites);
      if (seen.length < 3) throw new Error("no");
    };
    const { machine } = await start([step("T6", run, { everyCommit: true })], SECOND);
    await machine.finish("T6");
    // The suites that passed with the old version run again, and it has all of its attempts.
    expect(seen).toEqual([undefined, undefined, undefined]);
    expect(await stored("T6")).toMatchObject({ state: "done", attempt: 2, detail: { commit: SECOND } });
  });
});

describe("a new Treasury", () => {
  const run = async ({ keep }: Attempt) => keep({ note: "ok", tx: "0xab" });
  const steps = [
    step("T1", run),
    step("T2", run, { keeps: ["tx"] }),
    step("T3", run, { everyCommit: true }),
    step("T5", () => Promise.reject(new Error("no")), { attempts: 1, keeps: ["tx"] }),
    step("T6", run),
  ];

  it("starts every step from nothing, also what was done and what usually lasts", async () => {
    const { machine, kill } = await start(steps);
    for (const id of ["T1", "T2", "T3"]) await machine.finish(id);
    const stuck = machine.finish("T5").catch(() => {});
    await vi.waitFor(() => expect(machine.stateOf("T5")).toBe("needs_agent"));
    kill();
    await stuck;

    // It doesn't matter whether there's a new version too.
    for (const commit of [FIRST, SECOND]) {
      const next = await start(steps, commit, { treasury: commit === FIRST ? NEW_TREASURY : TREASURY });
      const { machine } = next;
      expect(machine.views.map(({ state }) => state)).toEqual(["pending", "pending", "pending", "pending", "pending"]);
      const begun = { commit, treasury: commit === FIRST ? NEW_TREASURY : TREASURY };
      for (const id of ["T1", "T2", "T3", "T5"]) expect(machine.detailOf(id)).toEqual(begun);
      expect(await stored("T6")).toBeUndefined();
      for (const id of ["T1", "T2", "T3"]) await machine.finish(id);
      // The next process finds the same Treasury, and goes on.
      const { machine: same } = await start(steps, commit, { treasury: begun.treasury });
      expect(same.views.map(({ state }) => state)).toEqual(["done", "done", "done", "pending", "pending"]);
    }
  });

  it("isn't seen in what an older version wrote, which didn't name any", async () => {
    await database.db.insert(launchSteps).values({ id: "T1", state: "done", detail: { note: "ok", commit: FIRST } });
    const { machine } = await start(steps, SECOND);
    expect(machine.stateOf("T1")).toBe("done");
  });
});

describe("the reason of a failure", () => {
  it("is its first sentence, without what could hold a key", () => {
    expect(reasonOf(new Error("It broke\nat line 1"))).toBe("It broke");
    expect(reasonOf(Object.assign(new Error("long story"), { shortMessage: "short" }))).toBe("short");
    expect(reasonOf("a text")).toBe("a text");
    expect(reasonOf(new Error("x".repeat(1_000)))).toHaveLength(300);
  });
});
