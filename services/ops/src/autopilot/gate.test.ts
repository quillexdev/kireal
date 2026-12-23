import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { OpsContext } from "../context.ts";
import { checkNodes } from "./gate.ts";
import { FakeNode, type LocalServer, warnings } from "./testing.ts";

let [one, two]: [FakeNode, FakeNode] = [new FakeNode(), new FakeNode()];
let servers: LocalServer[];
let lines: string[];
let controller: AbortController;
beforeEach(async () => {
  [one, two] = [new FakeNode(), new FakeNode()];
  servers = await Promise.all([one.serve(), two.serve()]);
  controller = new AbortController();
});
afterEach(() => Promise.all(servers.map((server) => server.close())));

/** Production with these two nodes. Here, two names of this computer stand for two providers. */
function check(env: Partial<OpsContext["env"]> = {}) {
  const [a, b] = servers.map(({ url }) => url) as [string, string];
  const { log, lines: written } = warnings();
  lines = written;
  return checkNodes({
    env: { APP_ENV: "production", RPC_URLS_A: [a], RPC_URLS_B: [b.replace("127.0.0.1", "localhost")], ...env },
    chain: { chainId: 4663 },
    life: { signal: controller.signal },
    log,
  } as unknown as OpsContext);
}
const item = (passed: boolean, detail: string) => ({
  id: "nodes",
  label: "Production reads from two independent nodes",
  passed,
  detail,
});

describe("two independent nodes", () => {
  it("agree on a block that both of them have, also if one is a little slower", async () => {
    [one.head, two.head] = [1_000n, 1_250n];
    expect(await check()).toEqual(item(true, "0.1 and localhost agree on block 700"));
    [one.head, two.head] = [2_300n, 2_000n];
    expect(await check()).toEqual(item(true, "0.1 and localhost agree on block 1700"));
    expect(lines).toEqual([]);
  });

  it("don't count while one of them doesn't answer, is far behind, or is somewhere else", async () => {
    two.isAway = true;
    expect(await check()).toEqual(item(false, "localhost doesn't answer"));
    expect(lines).toContain("a node doesn't answer");
    [two.isAway, one.isAway] = [false, true];
    expect(await check()).toEqual(item(false, "0.1 doesn't answer"));
    one.isAway = false;

    two.head = one.head + 301n;
    expect(await check()).toEqual(item(false, "0.1 is 301 blocks behind localhost"));
    two.head = one.head;
    two.history = 1n;
    expect(await check()).toEqual(item(false, "0.1 and localhost don't agree on block 700"));
    two.history = 0n;
    [one.head, two.head] = [299n, 310n];
    expect(await check()).toEqual(item(false, "The network doesn't have 300 blocks yet"));

    await servers[1]?.close();
    servers[1] = await new FakeNode(46630).serve();
    expect(await check()).toEqual(item(false, "One of them is on another network"));
  });

  it("aren't two names for the same thing", async () => {
    const [a] = servers.map(({ url }) => url) as [string];
    expect(await check({ RPC_URLS_B: undefined })).toEqual(item(false, "There is only one"));
    expect(await check({ RPC_URLS_B: [a] })).toEqual(item(false, "Both belong to the same provider"));
    const own = { RPC_URLS_A: ["https://one.example.com/key"], RPC_URLS_B: ["https://two.example.com"] };
    expect(await check(own)).toEqual(item(false, "Both belong to the same provider"));
    // The rehearsal only has one computer. There, two doors of it stand for two providers.
    const doors = { RPC_URLS_A: [`${a}/a`], RPC_URLS_B: [`${a}/b`] };
    expect(await check({ ...doors, APP_ENV: "rehearsal" })).toEqual(item(true, "/a and /b agree on block 700"));
  });

  it("aren't asked any more once the container stops", async () => {
    one.before = () => {
      controller.abort(new Error("SIGTERM"));
      one.isAway = true;
    };
    await expect(check()).rejects.toThrow("SIGTERM");
  });
});
