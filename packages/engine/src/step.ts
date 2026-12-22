import { amount0Delta, amount1Delta, nextSqrtPriceFromInput } from "./amounts.ts";
import { fail, MAX_I256, mulDiv, mulDivUp, PIPS } from "./int.ts";
import type { Step } from "./types.ts";

/** One exact-input step inside a single price range. Amounts are positive. */
export function swapStep(price: bigint, target: bigint, liquidity: bigint, remaining: bigint, feePips: bigint): Step {
  if (remaining < 0n || remaining > MAX_I256) fail("OVERFLOW");
  if (feePips < 0n || feePips >= PIPS) fail("BAD_NUMBER");
  const zeroForOne = price >= target;
  const lessFee = mulDiv(remaining, PIPS - feePips, PIPS);
  const toTarget = zeroForOne
    ? amount0Delta(target, price, liquidity, true)
    : amount1Delta(price, target, liquidity, true);
  let next: bigint;
  let amountIn: bigint;
  let fee: bigint;
  if (lessFee >= toTarget) {
    next = target;
    amountIn = toTarget;
    fee = mulDivUp(toTarget, feePips, PIPS - feePips);
  } else {
    next = nextSqrtPriceFromInput(price, liquidity, lessFee, zeroForOne);
    amountIn = lessFee;
    fee = remaining - lessFee;
  }
  const amountOut = zeroForOne
    ? amount1Delta(next, price, liquidity, false)
    : amount0Delta(price, next, liquidity, false);
  return { next, amountIn, amountOut, fee };
}
