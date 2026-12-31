import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Suite } from "../suite.ts";
import * as closed from "./closed.ts";
import { Site } from "./site.ts";
import type { Playground, Stage } from "./stage.ts";
import { webSuite } from "./web.ts";

afterEach(() => vi.restoreAllMocks());

const leg = { pool: 0 };
const report = {
  hash: `0x${"1".repeat(64)}`,
  chainCheck: "match",
  quote: { asset: "ETH" },
  token: { address: `0x${"2".repeat(40)}`, symbol: "ABC" },
  sizes: [{ engine: { legs: [leg, leg] } }],
};
const listed = { ...report, quote: "ETH" };

/** The cases that the suite has in an environment. None of them runs. */
async function casesIn(env: Stage["env"], play: Playground | null): Promise<readonly string[]> {
  const close = vi.fn(async () => {});
  vi.spyOn(Site, "open").mockResolvedValue({ close } as unknown as Site);
  vi.spyOn(closed, "readConfig").mockResolvedValue({ locksOpen: true } as Awaited<
    ReturnType<typeof closed.readConfig>
  >);
  const api = {
    get: async (path: string) => {
      if (path.startsWith("/v1/reports?")) return { items: [listed], nextCursor: null };
      if (path.startsWith("/v1/locks?")) return { items: [], nextCursor: null };
      return report;
    },
    report: async () => report,
  };
  const ids: string[] = [];
  const t = { test: async (id: string) => void ids.push(id) } as unknown as Suite;
  const pictures = join(tmpdir(), "kireal-no-pictures");
  await webSuite(t, { env, play, api, pictures } as unknown as Stage);
  expect(close).toHaveBeenCalledTimes(1);
  return ids;
}
const play = { newToken: async () => report.token.address } as unknown as Playground;

describe("the suite for the website", () => {
  it("only has the cases of docs/12 section 1 in production", async () => {
    const ids = await casesIn("production", null);
    expect(new Set(ids.map((id) => id.replace(/-.*/, "")))).toEqual(
      new Set(["W1", "W2", "W3", "W4", "W5", "W6", "W12", "W13", "W15"]),
    );
  });

  it("has all of them where wallets can play, and none of them twice", async () => {
    const ids = await casesIn("staging", play);
    const groups = new Set(ids.map((id) => id.replace(/-.*/, "")));
    expect(groups).toEqual(new Set(Array.from({ length: 16 }, (_, i) => `W${i + 1}`)));
    expect(new Set(ids).size).toBe(ids.length);
  });
});
