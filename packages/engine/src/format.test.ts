import { describe, expect, it } from "vitest";
import { formatAmount, formatExact, formatRatio, formatUnits, spotPriceDecimal } from "./format.ts";
import { sqrtPriceAtTick } from "./index.ts";

const E18 = 10n ** 18n;

describe("display", () => {
  it("shows exact values", () => {
    expect(formatUnits(2395971933187293172n, 18)).toBe("2.395971933187293172");
    expect(formatUnits(1n, 18)).toBe("0.000000000000000001");
    expect(formatUnits(1500000n, 6)).toBe("1.5");
    expect(formatUnits(42n, 0)).toBe("42");
    expect(formatExact(1234567n * E18 + 1n, 18)).toBe("1,234,567.000000000000000001");
  });
  it("never shows more than there is", () => {
    expect(formatAmount(2395971933187293172n, 18)).toBe("2.39597");
    expect(formatAmount(999999999999999999n, 18)).toBe("0.999999");
    expect(formatAmount(1999999999999n, 6)).toBe("1.99999M");
  });
  it("keeps six significant digits at every size", () => {
    expect(formatAmount(0n, 18)).toBe("0");
    expect(formatAmount(1n, 18)).toBe("<0.000001");
    expect(formatAmount(10n ** 12n, 18)).toBe("0.000001");
    expect(formatAmount(1234567890123n, 18)).toBe("0.00000123456");
    expect(formatAmount(123456789n * 10n ** 13n, 18)).toBe("1,234.56");
    expect(formatAmount(999999n * E18, 18)).toBe("999,999");
    expect(formatAmount(1000000n * E18, 18)).toBe("1M");
    expect(formatAmount(1073000191n * E18, 18)).toBe("1.073B");
    expect(formatAmount(999999999999999n * E18, 18)).toBe("999.999T");
    expect(formatAmount(123456789012345678901234567890n * E18, 18)).toBe("1.23456e29");
  });
  it("never rounds a share to zero", () => {
    expect(formatRatio(0n, 100n)).toBe("0%");
    expect(formatRatio(1n, 10n ** 9n)).toBe("<0.01%");
    expect(formatRatio(5n, 10000n)).toBe("0.05%");
    expect(formatRatio(999n, 10000n)).toBe("9.99%");
    expect(formatRatio(1000n, 10000n)).toBe("10.0%");
    expect(formatRatio(9999n, 10000n)).toBe("99.9%");
    expect(formatRatio(10001n, 10000n)).toBe("100.0%");
    expect(formatRatio(123456n, 10000n)).toBe("1,234.5%");
    expect(formatRatio(1n, 0n)).toBeNull();
  });
  it("gives the price in both directions", () => {
    expect(spotPriceDecimal({ sqrtPrice: sqrtPriceAtTick(0), zeroForOne: true }, 18, 18)).toBe("1.000000000000000000");
    expect(spotPriceDecimal({ sqrtPrice: sqrtPriceAtTick(0), zeroForOne: false }, 18, 6)).toBe(
      "1000000000000.000000000000000000",
    );
    expect(spotPriceDecimal({ sqrtPrice: sqrtPriceAtTick(-115140), zeroForOne: true }, 18, 18)).toMatch(
      /^0\.00000999\d+$/,
    );
  });
});
