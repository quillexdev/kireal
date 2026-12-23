import { describe, expect, it } from "vitest";
import { needOf, USED } from "./reports.ts";

const CASES = Object.keys(USED) as (keyof typeof USED)[];
const MILLION = 1_000_000n;
/** From gas that costs nothing to a thousand gwei. */
const PRICES = [0n, 10n ** 7n, 10n ** 9n, 10n ** 12n];

describe("the wallets of the suite about reports", () => {
  it("never get more than 45 million gas and the ETH for the pools of their case", () => {
    for (const price of PRICES) {
      for (const id of CASES) expect(needOf(id, price) - needOf(id, 0n)).toBeLessThanOrEqual(45n * MILLION * price);
    }
    // 0.00015 ETH
    for (const id of CASES) expect(needOf(id, 0n)).toBeLessThan(15n * 10n ** 13n);
  });

  it("can still pay the whole limit of a swap when their case has used all of its gas", () => {
    for (const id of CASES) {
      const left = needOf(id, 1n) - needOf(id, 0n) - BigInt(USED[id].gas) * MILLION;
      // 5 million at the price that sendAll offers: twice what viem suggests, which is 1.2 times the price now.
      expect(left, id).toBeGreaterThanOrEqual((5n * MILLION * 24n) / 10n);
    }
  });

  it("all together fit into the funds with which the autopilot starts, whatever gas costs", () => {
    // For all suites: 350 million gas at twice the price, and 0.004 ETH.
    for (const price of PRICES) {
      const all = CASES.reduce((sum, id) => sum + needOf(id, price), 0n);
      expect(all).toBeLessThan(700n * MILLION * price + 4n * 10n ** 15n);
    }
  });
});
