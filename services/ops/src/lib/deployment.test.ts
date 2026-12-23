import type { Address, Hex } from "@kireal/engine";
import { toHex } from "viem";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FakeNode, type LocalServer, moneyOn, warnings } from "../autopilot/testing.ts";
import type { OpsContext } from "../context.ts";
import { deployments } from "./deployment.ts";

const NAMES = ["KirealMath", "KirealLocks", "KirealReports"] as const;
const [math, locks, reports] = ["1", "2", "3"].map((digit) => `0x${digit.repeat(40)}`) as [Address, Address, Address];
const txOf = (nonce: number) => toHex(0xabc0 + nonce, { size: 32 });

let node: FakeNode;
let server: LocalServer;
let context: OpsContext;
let lines: string[];
let controller: AbortController;
beforeEach(async () => {
  node = new FakeNode();
  node.head = 3_000_000n;
  server = await node.serve();
  controller = new AbortController();
  const { log, lines: written } = warnings();
  lines = written;
  const contracts = { math, locks, reports };
  context = { ...moneyOn(server.url), contracts, life: { signal: controller.signal }, log } as unknown as OpsContext;
});
afterEach(() => server.close());

/** The Treasury has sent its first transactions in these blocks, and somebody else has sent some of his own. */
function sent(...blocks: readonly bigint[]): void {
  const treasury = context.wallets.treasury.account.address.toLowerCase() as Address;
  for (const [nonce, block] of blocks.entries()) {
    const other = { hash: toHex(0xdef0 + nonce, { size: 32 }), from: `0x${"9".repeat(40)}` as Address };
    node.mined.push({ ...other, nonce, block }, { hash: txOf(nonce), from: treasury, nonce, block });
  }
}
const entry = (nonce: 0 | 1 | 2, tx: Hex | null, block: number | null) => ({
  name: NAMES[nonce],
  address: [math, locks, reports][nonce],
  tx,
  block,
});
/** Everything about contracts whose transactions are in these blocks. */
const allIn = (...blocks: readonly [bigint, bigint, bigint]) => ({
  contracts: ([0, 1, 2] as const).map((nonce) => entry(nonce, txOf(nonce), Number(blocks[nonce]))),
  tx: txOf(2),
});

describe("where the three contracts were created", () => {
  it("is found on the chain, whenever that was", async () => {
    const { head } = node;
    for (const blocks of [
      [head - 2n, head - 1n, head],
      [head - 900n, head - 700n, head - 3n],
      [40_321n, 40_321n, 40_350n],
      [0n, 0n, 1n],
    ] as [bigint, bigint, bigint][]) {
      node.mined.length = 0;
      node.requests = 0;
      // Later it has paid for other things.
      sent(...blocks, head, head);
      expect(await deployments(context, {})).toEqual(allIn(...blocks));
      expect(node.requests).toBeLessThan(150);
    }
    expect(lines).toEqual([]);
  });

  it("is only searched for once", async () => {
    sent(10n, 20n, 30n);
    const known = await deployments(context, {});
    node.isAway = true;
    expect(await deployments(context, known)).toEqual(known);
    // It says nothing about contracts at other addresses.
    const [a, b, c] = ["4", "5", "6"].map((digit) => `0x${digit.repeat(40)}`);
    const others = { ...context, contracts: { math: a, locks: b, reports: c } } as unknown as OpsContext;
    expect((await deployments(others, known)).contracts?.map(({ tx }) => tx)).toEqual([null, null, null]);
  });

  it("stays open if no node can say it any more, and that stops nothing", async () => {
    sent(1_000_000n, 1_000_001n, 2_999_990n);
    // Most nodes only know for some minutes who had sent how much.
    node.oldest = 2_999_500n;
    const found = await deployments(context, { tx: txOf(9) });
    expect(found).toEqual({
      contracts: [entry(0, null, null), entry(1, null, null), entry(2, txOf(2), 2_999_990)],
      tx: txOf(2),
    });
    expect(lines).toHaveLength(2);
    // Another node knows more, and what is known already stays.
    node.oldest = 0n;
    expect(await deployments(context, found)).toEqual(allIn(1_000_000n, 1_000_001n, 2_999_990n));
    // The transaction that an earlier version of the step has kept is better than none.
    node.isAway = true;
    expect((await deployments(context, { tx: txOf(9) })).tx).toBe(txOf(9));
  });

  it("isn't searched for any longer once the container stops", async () => {
    sent(10n, 20n, 30n);
    node.before = () => {
      controller.abort(new Error("SIGTERM"));
      node.isAway = true;
    };
    await expect(deployments(context, {})).rejects.toThrow("SIGTERM");
  });
});
