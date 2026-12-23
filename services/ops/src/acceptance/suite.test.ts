import type { Log } from "@kireal/service-shared/log";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Suite } from "./suite.ts";

const log = { info: vi.fn(), error: vi.fn() };
let stop: AbortController;
beforeEach(() => {
  vi.clearAllMocks();
  stop = new AbortController();
});
const make = (only?: readonly string[]) =>
  new Suite("web", log as unknown as Log, stop.signal, only ? new Set(only) : null);
/** Runs three cases, of which the second one fails. */
async function runThree(t: Suite): Promise<void> {
  await t.test("W10", "the last one", async () => "ten");
  await t.test("W2", "a broken one", async () => {
    throw new Error("it's broken");
  });
  await t.test("W1", "the first one", async () => "one");
  t.finish();
}

describe("a suite", () => {
  it("goes on after a failure, and shows its cases in order", async () => {
    const t = make();
    await runThree(t);
    expect(t.results).toMatchObject([
      { id: "W1", passed: true, detail: "one" },
      { id: "W2", passed: false, detail: "it's broken" },
      { id: "W10", passed: true, detail: "ten" },
    ]);
    expect(t.passed).toBe(false);
    expect([log.info.mock.calls.length, log.error.mock.calls.length]).toEqual([2, 1]);
  });

  it("only runs the cases that somebody names", async () => {
    const t = make(["W1", "W10"]);
    await runThree(t);
    expect(t.results.map(({ id }) => id)).toEqual(["W1", "W10"]);
    expect(t.passed).toBe(true);
  });

  it("fails if it doesn't have one of the named cases, and says what it has", async () => {
    const t = make(["W1", "W99", ""]);
    await runThree(t);
    expect(t.passed).toBe(false);
    const [, , missing] = t.results;
    expect(t.results.filter(({ passed }) => !passed).map(({ id }) => id)).toEqual(["", "W99"]);
    expect(missing).toMatchObject({ id: "W99", detail: "The cases here are W10, W2, W1" });
    expect(log.error).toHaveBeenCalledTimes(2);
  });

  it("without any case hasn't passed", () => {
    const t = make();
    t.finish();
    expect([t.results, t.passed]).toEqual([[], false]);
  });

  it("stops with the process, and doesn't call that a failure", async () => {
    const t = make();
    const first = t.test("W1", "a long one", () => {
      stop.abort(new Error("SIGTERM"));
      return Promise.reject(new Error("something that was cut off"));
    });
    await expect(first).rejects.toThrow("SIGTERM");
    await expect(t.test("W2", "the next one", async () => "two")).rejects.toThrow("SIGTERM");
    expect(t.results).toEqual([]);
  });
});
