import { nodeError } from "@kireal/chain/testing";
import type { PublicClient } from "viem";
import { describe, expect, it } from "vitest";
import type { Log } from "./log.ts";
import { waitForChain } from "./start.ts";

/** `answer` gives the chain ID of the node, or fails like one. */
function setUp(answer: () => number) {
  const client = { getChainId: async () => answer() } as unknown as PublicClient;
  const warnings: unknown[] = [];
  const log = { warn: (fields: unknown) => void warnings.push(fields) } as unknown as Log;
  const ending = new AbortController();
  const wait = () => waitForChain(client, 4_663, "RPC_URLS_A", { log, signal: ending.signal, everyMs: 1 });
  return { warnings, ending, wait };
}
const busy = () => nodeError(429, "Too Many Requests");

describe("a service that starts", () => {
  it("waits for its node, however long that takes", async () => {
    let failures = 0;
    const { warnings, wait } = setUp(() => {
      if (failures++ < 25) throw busy();
      return 4_663;
    });
    await wait();
    expect(warnings).toHaveLength(25);
    expect(warnings[0]).toMatchObject({ source: "RPC_URLS_A" });
  });

  it("ends at once if the node is on another network", async () => {
    const { warnings, wait } = setUp(() => 46_630);
    await expect(wait()).rejects.toThrow("RPC_URLS_A is on chain 46630, not on 4663");
    expect(warnings).toEqual([]);
  });

  it("stops waiting when the process ends", async () => {
    const { ending, wait } = setUp(() => {
      ending.abort(new Error("SIGTERM"));
      throw busy();
    });
    await expect(wait()).rejects.toThrow("SIGTERM");
  });
});
