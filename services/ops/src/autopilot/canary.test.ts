import { MAINNET } from "@kireal/chain";
import { contract, nodeError } from "@kireal/chain/testing";
import { parseAbi } from "viem";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { OpsContext } from "../context.ts";
import type { Wallet } from "../lib/wallets.ts";
import { CANARY_AMOUNT, canaryHolds, returnRest } from "./canary.ts";
import { FakeNode, type LocalServer, moneyOn, warnings } from "./testing.ts";

const { weth } = MAINNET.uniswap;
const LEFT = 5n * 10n ** 13n;

let node: FakeNode;
let server: LocalServer;
let context: OpsContext;
let lines: string[];
let controller: AbortController;
/** What the canary has in WETH. */
let wrapped: bigint;
beforeEach(async () => {
  node = new FakeNode();
  wrapped = CANARY_AMOUNT;
  node.contracts.set(weth, contract(parseAbi(["function balanceOf(address) view returns (uint256)"]), balances()));
  node.effects.set(weth, (from) => {
    node.add(from, wrapped);
    wrapped = 0n;
  });
  server = await node.serve();
  controller = new AbortController();
  const { log, lines: written } = warnings();
  lines = written;
  context = { ...moneyOn(server.url), life: { signal: controller.signal }, log } as unknown as OpsContext;
  node.add((context.wallets.canary as Wallet).account.address, LEFT);
});
afterEach(() => server.close());
const balances = () => ({ balanceOf: () => wrapped });
const treasury = () => node.balanceOf(context.wallets.treasury.account.address);

describe("what the canary has left", () => {
  it("goes back to the Treasury, however expensive data on Ethereum is", async () => {
    node.transferGas = 250_000n;
    expect(await canaryHolds(context)).toBe(CANARY_AMOUNT + LEFT);
    expect(await returnRest(context)).toBe(true);
    expect(treasury()).toBeGreaterThan(((CANARY_AMOUNT + LEFT) * 8n) / 10n);
    expect([wrapped, lines]).toEqual([0n, []]);
  });

  it("stays where it is if that doesn't work, and nothing else fails because of it", async () => {
    node.before = (method) => {
      if (method === "eth_sendRawTransaction") throw nodeError(-32000, "the queue is full");
    };
    expect(await returnRest(context)).toBe(false);
    expect(await canaryHolds(context)).toBe(CANARY_AMOUNT + LEFT);
    expect(lines).toEqual(["the canary couldn't send the rest back to the Treasury"]);
  });

  it("is left to the next container if this one stops", async () => {
    node.before = () => {
      controller.abort(new Error("SIGTERM"));
      node.isAway = true;
    };
    await expect(returnRest(context)).rejects.toThrow("SIGTERM");
  });
});
