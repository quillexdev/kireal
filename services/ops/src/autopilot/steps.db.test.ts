import { launchSteps } from "@kireal/db";
import { createTestDatabase, type TestDatabase } from "@kireal/db/testing";
import type { Log } from "@kireal/service-shared/log";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, inject, it, vi } from "vitest";
import { type Attempt, Machine, reasonOf, type Step } from "./steps.ts";

const FIRST = "1".repeat(40);
const SECOND = "2".repeat(40);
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
async function start(steps: readonly Step[], commit = FIRST) {
  const controller = new AbortController();
  const changed = vi.fn(async () => {});
  const life = { signal: controller.signal };
  const raise = vi.fn(async () => {});
  const tools = { alarms: { raise }, db: database.db, log, life, commit, changed };
  const machine = new Machine(steps, { ...tools, pollMs: POLL_MS, pauseMs: 1 });
  await machine.load();
  await machine.renew();
  return { machine, changed, raise, kill: () => controller.abort(new Error("SIGTERM")) };
}
const stored = async (id: string) =>
  (await database.db.select().from(launchSteps).where(eq(launchSteps.id, id)))[0] as typeof launchSteps.$inferSelect;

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
      detail: { note: "All good", tx: "0xab", block: "7", commit: FIRST },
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

  it("tries again, then waits for an agent, and starts over when one has reset it", async () => {
    let isBroken = true;
    const run = vi.fn(async ({ keep }: Attempt) => {
      await keep({ progress: 1 });
      if (isBroken) throw new Error("https://key@node.example/secret refused it\nwith many more words");
    });
    const { machine, raise } = await start([step("T2", run)]);
    const end = machine.finish("T2");
    await vi.waitFor(async () => expect((await stored("T2")).state).toBe("needs_agent"));
    expect(run).toHaveBeenCalledTimes(3);
    const row = await stored("T2");
    expect(row).toMatchObject({ attempt: 3, detail: { progress: 1 } });
    const { note } = row.detail as { note: string };
    expect(note).toMatch(/refused it$/);
    expect(note).not.toMatch(/secret|key@/);
    await vi.waitFor(() => expect(raise.mock.calls).toEqual([["AUTOPILOT_STOPPED", { step: "T2", note }]]));
    // Nothing happens by itself, not even in another process.
    await new Promise((done) => setTimeout(done, 5 * POLL_MS));
    expect(run).toHaveBeenCalledTimes(3);
    expect((await start([step("T2", run)])).machine.stateOf("T2")).toBe("needs_agent");

    isBroken = false;
    await database.db.update(launchSteps).set({ state: "pending" }).where(eq(launchSteps.id, "T2"));
    await end;
    expect(run).toHaveBeenCalledTimes(4);
    expect(await stored("T2")).toMatchObject({ state: "done", attempt: 0, detail: { note: null, progress: 1 } });
  });

  it("isn't done before that is written down", async () => {
    const run = vi.fn(async () => void (await database.pool.query("alter table launch_steps rename to gone")));
    const { machine } = await start([step("T1", run)]);
    let isOver = false;
    const end = machine.finish("T1").then(() => {
      isOver = true;
    });
    await vi.waitFor(() => expect(run).toHaveBeenCalled());
    await new Promise((done) => setTimeout(done, 5 * POLL_MS));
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
  it("starts again what isn't done, and what only counts for one commit", async () => {
    const run = vi.fn(async ({ detail, keep }: Attempt) => {
      if (detail.fails) throw new Error("no");
      await keep({ note: "ok" });
    });
    const steps = [step("T1", run), step("T3", run, { everyCommit: true }), step("T5", run, { attempts: 1 })];
    await database.db.insert(launchSteps).values({ id: "T5", state: "pending", detail: { fails: true, count: 4 } });
    const { machine, kill } = await start(steps);
    await machine.finish("T1");
    await machine.finish("T3");
    const stuck = machine.finish("T5").catch(() => {});
    await vi.waitFor(() => expect(machine.stateOf("T5")).toBe("needs_agent"));
    kill();
    await stuck;

    const same = await start(steps);
    expect(same.machine.views.map(({ state }) => state)).toEqual(["done", "done", "needs_agent"]);
    const next = await start(steps, SECOND);
    expect(next.machine.views.map(({ state }) => state)).toEqual(["done", "pending", "pending"]);
    // What isn't bound to a commit still knows how far it was.
    expect(next.machine.detailOf("T3")).toEqual({ commit: SECOND });
    expect(next.machine.detailOf("T5")).toMatchObject({ count: 4, commit: SECOND });
    expect(await stored("T5")).toMatchObject({ state: "pending", attempt: 0, startedAt: null });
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
