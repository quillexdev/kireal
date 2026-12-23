import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEAD, ETH } from "@kireal/chain";
import { nodeError } from "@kireal/chain/testing";
import { type Address, computeReport, type Hex, parseSnapshot, sell } from "@kireal/engine";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { call, TOKEN, V4_POOL, World } from "./testing.ts";

let world: World;
let hash: Hex;
let bytes: Uint8Array;
let details: { readonly blockHash: Hex; readonly blockNumber: string; readonly v4Pools: readonly unknown[] };

/** Everything that Uniswap would pay, from the engine. */
const honest = (kind: "v3" | "v4", amount: bigint) => {
  const pool = parseSnapshot(bytes).pools.find((one) => one.kind === kind);
  return pool ? sell(pool, amount).out : null;
};

beforeEach(async () => {
  world = await new World().start();
  const file = join(mkdtempSync(join(tmpdir(), "kireal-")), "token.snapshot");
  await call("report", TOKEN, "--rpc", world.rpc, "--out", file);
  bytes = new Uint8Array(readFileSync(file));
  hash = computeReport(bytes).hash;
  details = { blockHash: world.fake.hashOf(20_000n), blockNumber: "20000", v4Pools: [V4_POOL] };
  world.published.set(`/v1/reports/${hash}`, details);
  world.published.set(`/v1/reports/${hash}/snapshot`, bytes);
  world.quote = honest;
  // Time goes on, and the check still has to read the block of the report.
  world.fake.block = 25_000n;
});
afterEach(() => world.stop());

const check = (...more: string[]) => call("check", hash, "--rpc", world.rpc, "--api", world.api, ...more);
const MATCH = "Result  Match. This computer got the same report, byte for byte.\n";
const INPUTS = "Inputs  Match. The node gives the same 11 lines for block 20000.\n";

describe("check", () => {
  it("compares the result, the inputs and the quotes", async () => {
    expect(await check()).toEqual({
      code: 0,
      out: `${MATCH}${INPUTS}Quotes  Match. Uniswap's quoter gives the same amounts for all 16 parts of the sales.\n`,
      err: "Reading block 20000 again\nAsking Uniswap's quoter\n",
    });
  });

  it("stops at a snapshot that gives another report", async () => {
    const other = new TextDecoder().decode(bytes).replace(/supply,\d/, "supply,2");
    world.published.set(`/v1/reports/${hash}/snapshot`, new TextEncoder().encode(other));
    const { code, out, err } = await check();
    expect([code, err]).toEqual([1, ""]);
    expect(out).toMatch(/^Result {2}No match\. The snapshot gives another report: 0x[0-9a-f]{64}\n$/);
  });

  it("lists the lines that the chain doesn't confirm", async () => {
    world.supply += 1n;
    world.balances.set(DEAD, 7n);
    const { code, out } = await check();
    expect(code).toBe(1);
    expect(out).toContain(`Inputs  No match. These lines aren't the same (- published, + from the node):
  - supply,${10n ** 24n}
  + supply,${10n ** 24n + 1n}
  + x,${DEAD},burn,7
Quotes  Match.`);
    world.balances.set(DEAD, world.supply);
    expect((await check()).out).toContain("couldn't be a report. This token reports an unusual supply");
  });

  it("lists the sales that Uniswap prices differently", async () => {
    world.quote = (kind, amount) => (kind === "v3" ? (honest(kind, amount) ?? 0n) + 1n : honest(kind, amount));
    const more = await check();
    expect(more.code).toBe(1);
    expect(more.out).toContain(
      `${INPUTS}Quotes  No match. 8 of 16 parts of the sales aren't the same:\n  0.1% in pool 0x3333`,
    );
    world.quote = (kind, amount) => (kind === "v3" ? null : honest(kind, amount));
    expect((await check()).out).toContain("in the report, the quoter refuses: no reason given\n");
  });

  it("says why a node can't help, and that nothing is known then", async () => {
    world.fake.before = (method) => {
      if (method === "eth_call") throw nodeError(-32_000, "missing trie node 12ab (path )");
    };
    expect(await check()).toEqual({
      code: 69,
      out: MATCH,
      err: "Reading block 20000 again\nThis node doesn't keep blocks this old. Use the address of an archive node.\n",
    });
    world.fake.before = () => {};
    world.fake.block = 19_000n;
    expect((await check()).err).toContain("This node hasn't got that far. Its newest block is 19000.\n");
    world.chainId = 1;
    expect(await check()).toMatchObject({ code: 69, err: expect.stringContaining("another chain, with the ID 1.\n") });
  });

  it("doesn't believe everything that the API says", async () => {
    world.published.set(`/v1/reports/${hash}`, {
      ...details,
      v4Pools: [{ ...V4_POOL, hooks: `0x${"01".repeat(20)}` }],
    });
    expect(await check()).toMatchObject({ code: 1, err: expect.stringContaining("doesn't fit this report") });
    world.published.set(`/v1/reports/${hash}`, { ...details, blockHash: world.fake.hashOf(1n) });
    expect(await check()).toMatchObject({
      code: 69,
      err: expect.stringContaining("another block with the same number"),
    });
    world.published.set(`/v1/reports/${hash}`, "<html>");
    expect(await check()).toMatchObject({ code: 69, err: `${world.api} doesn't answer like Kireal's API.\n` });
    world.published.clear();
    expect(await check()).toEqual({ code: 1, out: "", err: "Kireal has no report with this hash.\n" });
  });

  it("explains wrong usage", async () => {
    expect((await call("check", "0x12", "--rpc", world.rpc)).err).toContain(
      "check needs the hash of one report\n\nUsage:",
    );
    expect(await call("check", hash)).toMatchObject({ code: 64, err: expect.stringContaining("--rpc <url>\n") });
    expect((await check("--quote", "ETH")).code).toBe(64);
  });
});

it("has no pool that only looks like one of the token", () => {
  // The tests above rely on this.
  expect([V4_POOL.currency0, V4_POOL.currency1]).toEqual([ETH, TOKEN as Address]);
});
