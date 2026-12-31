import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Config } from "../../lib/api";
import { queryOf } from "../../lib/query";
import { arePaused } from "./pause";

vi.mock("../../lib/site", () => ({ site: { apiUrl: "https://api.example" } }));

const config = (newLocksPaused: boolean) => ({ newLocksPaused, locksOpen: true }) as Config;
const answers = (answer: () => Response) =>
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => answer()),
  );

beforeEach(() => {
  vi.stubGlobal("window", globalThis);
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe("arePaused", () => {
  it("asks the server at once, and tells the whole page if it paused new locks", async () => {
    const page = queryOf({ queryKey: ["config"], queryFn: async () => config(false), initialData: config(false) });
    const seen = vi.fn();
    page.subscribe(seen);

    answers(() => Response.json(config(false)));
    expect(await arePaused()).toBe(false);
    expect(vi.mocked(fetch)).toHaveBeenLastCalledWith("https://api.example/v1/config", expect.anything());
    expect(seen).not.toHaveBeenCalled();

    answers(() => Response.json(config(true)));
    expect(await arePaused()).toBe(true);
    expect(seen).toHaveBeenCalledTimes(1);
    expect(page.current().data).toEqual(config(true));
  });

  it("doesn't say that everything is fine if the server doesn't", async () => {
    answers(() => new Response(null, { status: 503 }));
    await expect(arePaused()).rejects.toThrow();
    vi.stubGlobal(
      "fetch",
      vi.fn(() => Promise.reject(new TypeError("Failed to fetch"))),
    );
    await expect(arePaused()).rejects.toThrow();
  });
});
