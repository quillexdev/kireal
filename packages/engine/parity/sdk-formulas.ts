import { expect, it } from "vitest";
import { random } from "../../../engine/vectors/random.mjs";
import {
  amount0Delta,
  amount1Delta,
  KirealError,
  MAX_SQRT_PRICE,
  MIN_SQRT_PRICE,
  nextSqrtPriceFromInput,
  sqrtPriceAtTick,
  swapStep,
  tickAtSqrtPrice,
} from "../src/index.ts";
import { fromJsbi, sdk, toJsbi } from "./sdk.ts";

const { SqrtPriceMath, SwapMath, TickMath } = sdk;
const MAX_U160 = (1n << 160n) - 1n;

/** Compares the formulas with the official SDK. Four parts of 4,000 rounds with 8 checks each make 128,000 checks. */
export function compareFormulas(part: number): void {
  it(`matches the Uniswap SDK's formulas, part ${part} of 4`, { timeout: 400_000 }, () => {
    let checks = 0;
    const same = (name: string, seed: number, mine: unknown, theirs: unknown) => {
      if (mine !== theirs) expect.fail(`${name} differs for seed ${seed}: ${mine} and ${theirs}`);
      checks++;
    };
    for (let seed = part; seed <= 16_000; seed += 4) {
      const r = random(seed + 1_000_000);
      const price = () => MIN_SQRT_PRICE + (r.sized(161, 33) % (MAX_SQRT_PRICE - MIN_SQRT_PRICE));
      const a = price();
      const near = a + r.sized(90);
      const b = r.chance(0.5) ? price() : near < MAX_SQRT_PRICE ? near : a;
      const [ja, jb] = [toJsbi(a), toJsbi(b)];
      const liquidity = r.sized(128, 1);
      const jl = toJsbi(liquidity);
      const up = r.chance(0.5);
      const tick = r.int(-887272, 887272);
      const amount = r.sized(200, 1);
      const fee = r.pick([0, 100, 500, 3000, 10000, r.int(0, 999_999)]);

      same("sqrtPriceAtTick", seed, sqrtPriceAtTick(tick), fromJsbi(TickMath.getSqrtRatioAtTick(tick)));
      same("tickAtSqrtPrice", seed, tickAtSqrtPrice(a), TickMath.getTickAtSqrtRatio(ja));
      same(
        "amount0Delta",
        seed,
        amount0Delta(a, b, liquidity, up),
        fromJsbi(SqrtPriceMath.getAmount0Delta(ja, jb, jl, up)),
      );
      same(
        "amount1Delta",
        seed,
        amount1Delta(a, b, liquidity, up),
        fromJsbi(SqrtPriceMath.getAmount1Delta(ja, jb, jl, up)),
      );
      for (const down of [true, false]) {
        const theirs = fromJsbi(SqrtPriceMath.getNextSqrtPriceFromInput(ja, jl, toJsbi(amount), down));
        let mine: bigint | string;
        try {
          mine = nextSqrtPriceFromInput(a, liquidity, amount, down);
        } catch (error) {
          mine = error instanceof KirealError ? error.code : String(error);
        }
        // The SDK doesn't check that a price fits in 160 bits. The contracts do.
        same("nextSqrtPriceFromInput", seed, mine, theirs > MAX_U160 ? "OVERFLOW" : theirs);
      }
      const [next, amountIn, amountOut, paid] = SwapMath.computeSwapStep(ja, jb, jl, toJsbi(amount), fee);
      const s = swapStep(a, b, liquidity, amount, BigInt(fee));
      same("swapStep price and output", seed, `${s.next} ${s.amountOut}`, `${fromJsbi(next)} ${fromJsbi(amountOut)}`);
      // v3 and v4 split "in" and "fee" differently inside a step, but their sum is the same.
      same("swapStep total input", seed, s.amountIn + s.fee, fromJsbi(amountIn) + fromJsbi(paid));
    }
    expect(checks).toBe(32_000);
  });
}
