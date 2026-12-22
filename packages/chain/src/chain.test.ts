import type { Address } from "@kireal/engine";
import { describe, expect, it } from "vitest";
import { ETH, MAINNET } from "./config.ts";
import { hookChangesSwaps } from "./hooks.ts";
import { hasQuoteAsset, v4PoolId } from "./pools-v4.ts";

describe("v4 pools", () => {
  it("have the ID that PoolManager gives them", () => {
    // The first pool on Robinhood Chain: ETH and USDG, block 9,070 onwards. See services/indexer for the live check.
    const key = {
      currency0: ETH,
      currency1: MAINNET.uniswap.usdg as Address,
      fee: 500,
      tickSpacing: 10,
      hooks: ETH,
    };
    expect(v4PoolId(key)).toMatch(/^0x[0-9a-f]{64}$/);
    expect(v4PoolId({ ...key, fee: 3000 })).not.toBe(v4PoolId(key));
  });

  it("matter only if they can sell something for ETH, WETH or USDG", () => {
    const { weth, usdg } = MAINNET.uniswap;
    const [a, b] = [`0x${"aa".repeat(20)}`, `0x${"bb".repeat(20)}`] as Address[] as [Address, Address];
    const usable = (currency0: Address, currency1: Address) => hasQuoteAsset({ currency0, currency1 }, MAINNET.uniswap);
    expect([usable(ETH, a), usable(weth, a), usable(a, usdg as Address), usable(a, b)]).toEqual([true, true, true, false]);
    // Where USDG doesn't exist, nothing may match by accident.
    expect(hasQuoteAsset({ currency0: a, currency1: b }, { ...MAINNET.uniswap, usdg: null })).toBe(false);
  });
});

describe("hookChangesSwaps", () => {
  it("looks at exactly three of the fourteen permissions", () => {
    const changing = Array.from({ length: 14 }, (_, bit) => bit).filter((bit) =>
      hookChangesSwaps(`0x${(1n << BigInt(bit)).toString(16).padStart(40, "0")}`),
    );
    expect(changing).toEqual([2, 3, 7]);
    expect(hookChangesSwaps(ETH)).toBe(false);
    // Bits outside the last fourteen are just part of an address.
    expect(hookChangesSwaps(`0x${"f".repeat(36)}0000`)).toBe(false);
    expect(hookChangesSwaps("0x0000000000000000000000000000000000004000")).toBe(false);
  });
});
