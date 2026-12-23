import { describe, expect, it } from "vitest";
import { random } from "../../../engine/vectors/random.mjs";
import { formatAmount, formatExact, formatRatio, formatUnits, spotPriceDecimal } from "./format.ts";
import { MAX_SQRT_PRICE, MIN_SQRT_PRICE, sqrtPriceAtTick } from "./index.ts";

const E18 = 10n ** 18n;
const ONE = 1n << 96n;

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
    expect(formatRatio(10000n, 10000n)).toBe("100%");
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
  it("gives the price in whole units of both, whichever of the two the pool names first", () => {
    const price = (sqrtPrice: bigint, zeroForOne: boolean, token = 18, quote = 18) =>
      spotPriceDecimal({ sqrtPrice, zeroForOne }, token, quote);
    expect(price(ONE, true)).toBe("1.000000000000000000");
    // The pool keeps the square root of how much of its second currency one unit of the first one costs.
    expect(price(2n * ONE, true)).toBe("4.000000000000000000");
    expect(price(2n * ONE, false)).toBe("0.250000000000000000");
    // One unit for one unit, but a USDG has 10^6 of them and a token 10^18.
    expect(price(ONE, true, 18, 6)).toBe("1000000000000.000000000000000000");
    expect(price(ONE, false, 6, 18)).toBe("0.000000000001000000");
    expect(price(ONE, true, 0, 18)).toBe("0.000000000000000001");
  });
  it("gives the price as the exact fraction, cut after 18 decimal places", () => {
    const r = random(7);
    for (let n = 0; n < 5_000; n++) {
      const sqrtPrice = MIN_SQRT_PRICE + r.below(r.chance(0.5) ? MAX_SQRT_PRICE - MIN_SQRT_PRICE : 1n << 100n);
      const [zeroForOne, token, quote] = [r.chance(0.5), r.int(0, 36), r.pick([6, 18])];
      const text = spotPriceDecimal({ sqrtPrice, zeroForOne }, token, quote);
      expect(text).toMatch(/^(0|[1-9]\d*)\.\d{18}$/);
      // One token is worth over / under of the quote asset.
      const [first, second] = [sqrtPrice ** 2n, 1n << 192n];
      const over = (zeroForOne ? first : second) * 10n ** BigInt(token);
      const under = (zeroForOne ? second : first) * 10n ** BigInt(quote);
      const digits = BigInt(text.replace(".", ""));
      const wanted = over * E18;
      expect(digits * under <= wanted && wanted < (digits + 1n) * under, `${sqrtPrice} ${zeroForOne}`).toBe(true);
    }
  });
});
