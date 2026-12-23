import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Job } from "./api";
import { follow, type Stage } from "./follow";

// The real file needs the variables of a build.
vi.mock("./site", () => ({ site: { apiUrl: "https://api.example" } }));

const HASH = `0x${"ab".repeat(32)}` as const;
const job = (changes: Partial<Job>): Job => ({
  id: "j1",
  state: "queued",
  blockNumber: null,
  hash: null,
  error: null,
  ...changes,
});
const says = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers });
const refuses = (code: string, status: number, headers = {}) =>
  says({ error: { code, message: code, requestId: "r1" } }, status, headers);

/** Follows a job for which the API gives these answers, one after another. The last one stays. */
function start(...answers: readonly (() => Response)[]) {
  const asked: number[] = [];
  const began = Date.now();
  const api = vi.fn(async () => {
    const answer = answers[Math.min(asked.length, answers.length - 1)] as () => Response;
    asked.push(Date.now() - began);
    return answer();
  });
  vi.stubGlobal("fetch", api);
  const stages: Stage[] = [];
  const stop = new AbortController();
  const end = follow("j1", (stage) => void stages.push(stage), stop.signal).catch((error: unknown) => error);
  return { asked, stages, stop, end };
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("a job that somebody waits for", () => {
  it("says where it is until there is a report", async () => {
    const { stages, end, asked } = start(
      () => says(job({ state: "queued" })),
      () => says(job({ state: "reading", blockNumber: "12" })),
      () => says(job({ state: "computing", blockNumber: "12" })),
      () => says(job({ state: "checking", blockNumber: "12" })),
      () => says(job({ state: "done", blockNumber: "12", hash: HASH })),
    );
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await end).toBe(HASH);
    expect(stages.map(({ at, block }) => [at, block])).toEqual([
      ["reading", null],
      ["reading", "12"],
      ["computing", "12"],
      ["checking", "12"],
    ]);
    expect(asked).toHaveLength(5);
    expect(vi.mocked(fetch)).toHaveBeenLastCalledWith("https://api.example/v1/jobs/j1", expect.anything());
  });

  it("only says that it waits for its turn if that takes a while, and after a minute that something is wrong", async () => {
    const { stages, stop, end } = start(() => says(job({ state: "queued" })));
    await vi.advanceTimersByTimeAsync(2_000);
    expect(new Set(stages.map(({ at }) => at))).toEqual(new Set(["reading"]));
    await vi.advanceTimersByTimeAsync(2_000);
    expect(stages.at(-1)).toEqual({ at: "queued", block: null, isLate: false });
    await vi.advanceTimersByTimeAsync(56_000);
    expect(stages.at(-1)).toMatchObject({ isLate: false });
    await vi.advanceTimersByTimeAsync(3_000);
    expect(stages.at(-1)).toEqual({ at: "queued", block: null, isLate: true });
    stop.abort();
    await end;
  });

  it("ends with the reason why there is no report", async () => {
    const error = { code: "NO_POOLS" as const, message: "Nobody buys it.", v2Pair: `0x${"1".repeat(40)}` as const };
    const { end, asked } = start(() => says(job({ state: "failed", error })));
    expect(await end).toMatchObject({ code: "NO_POOLS", said: "Nobody buys it.", v2Pair: error.v2Pair });
    expect(asked).toHaveLength(1);
  });

  it("goes on after a few answers that never came, and counts from the start after each one that did", async () => {
    const lost = () => {
      throw new TypeError("Failed to fetch");
    };
    const working = () => says(job({ state: "reading", blockNumber: "12" }));
    const { end, asked } = start(
      lost,
      () => refuses("INTERNAL", 502),
      () => refuses("UPSTREAM_UNAVAILABLE", 503),
      working,
      lost,
      lost,
      lost,
      () => says(job({ state: "done", hash: HASH })),
    );
    await vi.advanceTimersByTimeAsync(60_000);
    expect(await end).toBe(HASH);
    expect(asked.slice(0, 4)).toEqual([0, 2_000, 6_000, 14_000]);
  });

  it("gives up after the fourth in a row", async () => {
    const { end, asked } = start(() => refuses("INTERNAL", 500));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(await end).toMatchObject({ code: "INTERNAL", status: 500 });
    expect(asked).toHaveLength(4);
  });

  it("waits as long as the API asks for if there were too many questions", async () => {
    const { end, asked } = start(
      () => refuses("RATE_LIMITED", 429, { "Retry-After": "17" }),
      () => says(job({ state: "done", hash: HASH })),
    );
    await vi.advanceTimersByTimeAsync(17_000);
    expect(await end).toBe(HASH);
    expect(asked).toEqual([0, 17_000]);
  });

  it("doesn't ask again about a job that the API has forgotten", async () => {
    const { end, asked } = start(() => refuses("JOB_NOT_FOUND", 404));
    expect(await end).toMatchObject({ code: "JOB_NOT_FOUND" });
    expect(asked).toHaveLength(1);
  });

  it("ends when nobody waits for it any more, also in a pause after a failure", async () => {
    for (const answer of [() => says(job({ state: "reading" })), () => refuses("INTERNAL", 500)]) {
      const { stop, end, asked } = start(answer);
      await vi.advanceTimersByTimeAsync(100);
      stop.abort(new Error("The page is closed"));
      expect(await end).toMatchObject({ message: "The page is closed" });
      await vi.advanceTimersByTimeAsync(20_000);
      expect(asked).toHaveLength(1);
    }
  });
});
