import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
// The real file needs the variables of a build.
vi.mock("./site", () => ({ site: { apiUrl: "https://api.example" } }));

type Api = (url: string, options: { readonly signal: AbortSignal }) => Promise<Response>;
const says =
  (body: unknown): Api =>
  async () =>
    new Response(JSON.stringify(body));
const refuses: Api = async () => new Response("", { status: 503 });
const isDown: Api = async () => {
  throw new TypeError("fetch failed");
};
const hangs: Api = (_, { signal }) =>
  new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason)));

const api = vi.fn<Api>();
/** Lets a website server draw a page that has to know what is open, and measures how long the page waits for that. */
async function draw() {
  const { knownConfig } = await import("./server");
  const began = Date.now();
  const answer = knownConfig().then((known) => ({ ...known, ms: Date.now() - began }));
  await vi.advanceTimersByTimeAsync(3_000);
  return answer;
}
const later = () => vi.advanceTimersByTimeAsync(10_000);

beforeEach(() => {
  vi.useFakeTimers();
  // The real one doesn't follow these timers.
  vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
    const stop = new AbortController();
    setTimeout(() => stop.abort(new DOMException("It took too long", "TimeoutError")), ms);
    return stop.signal;
  });
  vi.stubGlobal("fetch", api);
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  // The next test begins with a server that has just started.
  vi.resetModules();
});

describe("what the server knows about the site", () => {
  const [closed, open] = [{ siteOpen: false }, { siteOpen: true }];

  it("is nothing until the API has answered once", async () => {
    for (const [trouble, ms] of [
      [isDown, 0],
      [refuses, 0],
      [hangs, 2_500],
    ] as const) {
      api.mockImplementation(trouble);
      expect(await draw()).toEqual({ config: null, isOld: true, ms });
      await later();
    }
    api.mockImplementation(says(closed));
    expect(await draw()).toEqual({ config: closed, isOld: false, ms: 0 });
  });

  it("stays what it was while the API doesn't answer, and is marked as old", async () => {
    api.mockImplementation(says(open));
    expect(await draw()).toMatchObject({ config: open, isOld: false });
    for (const trouble of [hangs, isDown, refuses]) {
      await later();
      api.mockImplementation(trouble);
      expect(await draw()).toMatchObject({ config: open, isOld: true });
    }
    await later();
    api.mockImplementation(says(closed));
    expect(await draw()).toMatchObject({ config: closed, isOld: false });
  });

  it("also comes from an answer that was too slow for its page", async () => {
    api.mockImplementation(async () => {
      await new Promise((resolve) => setTimeout(resolve, 4_000));
      return new Response(JSON.stringify(open));
    });
    expect(await draw()).toEqual({ config: null, isOld: true, ms: 2_500 });
    expect(await draw()).toEqual({ config: open, isOld: false, ms: 1_000 });
  });

  it("is at most five seconds old while the API answers", async () => {
    api.mockImplementation(says(closed));
    await draw();
    api.mockImplementation(says(open));
    expect(await draw()).toMatchObject({ config: closed });
    expect(await draw()).toMatchObject({ config: open });
  });
});
