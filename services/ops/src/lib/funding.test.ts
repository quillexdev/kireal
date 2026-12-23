import { nodeError } from "@kireal/chain/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FakeNode, type LocalServer, moneyOn, warnings } from "../autopilot/testing.ts";
import type { OpsContext } from "../context.ts";
import { collect, giveBack } from "./funding.ts";
import type { Wallet } from "./wallets.ts";

const GWEI = 10n ** 9n;
const MILLIETHER = 10n ** 15n;

let node: FakeNode;
let server: LocalServer;
let context: OpsContext;
let lines: string[];
let controller: AbortController;
beforeEach(async () => {
  node = new FakeNode();
  server = await node.serve();
  controller = new AbortController();
  const { log, lines: written } = warnings();
  lines = written;
  context = { ...moneyOn(server.url), life: { signal: controller.signal }, log } as unknown as OpsContext;
});
afterEach(() => server.close());

const has = ({ account }: Wallet) => node.balanceOf(account.address);
const treasury = () => has(context.wallets.treasury);
const canary = () => context.wallets.canary as Wallet;

describe("a wallet that isn't needed any more", () => {
  it("gives back nearly everything, whatever its payment costs, also if prices rise in between", async () => {
    let before = 0n;
    for (const gasPrice of [GWEI / 1_000n, GWEI / 50n, 40n * GWEI]) {
      // Data on Ethereum can cost much more than the payment itself.
      for (const transferGas of [21_000n, 60_000n, 400_000n]) {
        Object.assign(node, { gasPrice, transferGas });
        const start = 100n * MILLIETHER + has(canary());
        node.add(canary().account.address, 100n * MILLIETHER);
        node.before = (method) => {
          if (method !== "eth_sendRawTransaction") return;
          Object.assign(node, { gasPrice: 2n * gasPrice, transferGas: (transferGas * 5n) / 4n });
        };
        await giveBack(context, canary());
        node.before = () => {};
        const most = 4n * transferGas * gasPrice;
        expect(has(canary())).toBeLessThan(most);
        expect(treasury() - before).toBeGreaterThan(start - most);
        before = treasury();
      }
    }
    expect(node.mined).toHaveLength(9);
  });

  it("sends nothing if that would cost more than there is", async () => {
    await giveBack(context, canary());
    node.add(canary().account.address, 21_000n * node.gasPrice);
    await giveBack(context, canary());
    expect(node.mined).toEqual([]);
  });
});

describe("the test wallets", () => {
  it("all give back what they have left, and one that can't just keeps it", async () => {
    const { testInfra, tests } = context.wallets;
    for (const wallet of [testInfra as Wallet, ...tests]) node.add(wallet.account.address, MILLIETHER);
    let sent = 0;
    node.before = (method) => {
      if (method === "eth_sendRawTransaction" && ++sent === 4) throw nodeError(-32000, "the queue is full");
    };
    await collect(context);
    const kept = tests.filter((wallet) => has(wallet) === MILLIETHER);
    expect([kept.length, lines]).toEqual([1, ["a test wallet couldn't send the rest back"]]);
    expect(treasury()).toBeGreaterThan((9n * MILLIETHER * 99n) / 100n);
    // This one makes changes between the cases, and nobody fills it again for that.
    expect(has(testInfra as Wallet)).toBe(MILLIETHER);
    await collect(context);
    expect(has(kept[0] as Wallet)).toBeLessThan(MILLIETHER / 100n);
  });

  it("are left alone once the container stops", async () => {
    node.add(context.wallets.tests[0]?.account.address ?? "", MILLIETHER);
    node.before = () => {
      controller.abort(new Error("SIGTERM"));
      node.isAway = true;
    };
    await expect(collect(context)).rejects.toThrow("SIGTERM");
  });
});
