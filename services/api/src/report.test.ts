import { MAX_SQRT_PRICE, MIN_SQRT_PRICE } from "@kireal/engine";
import { describe, expect, it } from "vitest";
import { random } from "../../../engine/vectors/random.mjs";
import { spotPrice } from "./report.ts";

const ONE = 1n << 96n;

describe("the price of a token in a pool", () => {
  it("is in whole units of both, whichever of the two the pool names first", () => {
    const price = (sqrtPrice: bigint, zeroForOne: boolean, token = 18, quote = 18) =>
      spotPrice({ sqrtPrice, zeroForOne }, token, quote);
    expect(price(ONE, true)).toBe("1.000000000000000000");
    // The pool keeps the square root of how much of its second currency one unit of the first one costs.
    expect(price(2n * ONE, true)).toBe("4.000000000000000000");
    expect(price(2n * ONE, false)).toBe("0.250000000000000000");
    // One unit for one unit, but a USDG has 10^6 of them and a token 10^18.
    expect(price(ONE, true, 18, 6)).toBe("1000000000000.000000000000000000");
    expect(price(ONE, false, 6, 18)).toBe("0.000000000001000000");
    expect(price(ONE, true, 0, 18)).toBe("0.000000000000000001");
  });

  it("is the exact fraction, cut after 18 decimal places", () => {
    const r = random(7);
    for (let n = 0; n < 5_000; n++) {
      const sqrtPrice = MIN_SQRT_PRICE + r.below(r.chance(0.5) ? MAX_SQRT_PRICE - MIN_SQRT_PRICE : 1n << 100n);
      const [zeroForOne, token, quote] = [r.chance(0.5), r.int(0, 36), r.pick([6, 18])];
      const text = spotPrice({ sqrtPrice, zeroForOne }, token, quote);
      expect(text).toMatch(/^(0|[1-9]\d*)\.\d{18}$/);
      // One token is worth over / under of the quote asset.
      const [first, second] = [sqrtPrice ** 2n, 1n << 192n];
      const over = (zeroForOne ? first : second) * 10n ** BigInt(token);
      const under = (zeroForOne ? second : first) * 10n ** BigInt(quote);
      const digits = BigInt(text.replace(".", ""));
      const wanted = over * 10n ** 18n;
      expect(digits * under <= wanted && wanted < (digits + 1n) * under, `${sqrtPrice} ${zeroForOne}`).toBe(true);
    }
  });
});
