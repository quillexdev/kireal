import { describe, expect, it } from "vitest";
import { priceText } from "./format";
import { parseAmount } from "./parse";
import { ticksUpTo } from "./scale";

describe("parseAmount", () => {
  it.each([
    ["1", 1_000_000n],
    ["1.5", 1_500_000n],
    [" 1,234.5 ", 1_234_500_000n],
    ["1 000", 1_000_000_000n],
    [".25", 250_000n],
    ["5.", 5_000_000n],
    ["0.1000000", 100_000n],
    ["0", 0n],
  ])("reads %j", (text, amount) => {
    expect(parseAmount(text, 6)).toBe(amount);
  });
  it.each(["", ".", "abc", "1.2.3", "1,23", "-1", "1e6", "0.0000001", "0x10"])("refuses %j", (text) => {
    expect(parseAmount(text, 6)).toBeNull();
  });
});

describe("priceText", () => {
  it("writes small prices out", () => {
    expect(priceText("0.000000001004218000")).toBe("0.000000001004");
    expect(priceText("0.000000000000000007")).toBe("0.000000000000000007");
    expect(priceText("0.000000000000000000")).toBe("<0.000000000000000001");
    expect(priceText("0.012345678900000000")).toBe("0.0123456");
    expect(priceText("1234.567800000000000000")).toBe("1,234.56");
  });
});

describe("ticksUpTo", () => {
  it("counts in round steps", () => {
    expect(ticksUpTo(1_000n)).toEqual([0n, 500n, 1_000n]);
    expect(ticksUpTo(950n)).toEqual([0n, 500n]);
    expect(ticksUpTo(0n)).toEqual([0n]);
    expect(ticksUpTo(3n)).toEqual([0n, 1n, 2n, 3n]);
  });
});
