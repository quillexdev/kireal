import { add, divUp, fail, fit, MAX_U160, MAX_U256, mulDiv, mulDivUp, Q96 } from "./int.ts";

/** The amount of token0 between two prices. */
export function amount0Delta(a: bigint, b: bigint, liquidity: bigint, roundUp: boolean): bigint {
  const lower = a > b ? b : a;
  const upper = a > b ? a : b;
  if (lower === 0n) fail("BAD_PRICE");
  const numerator = liquidity << 96n;
  const difference = upper - lower;
  return roundUp ? divUp(mulDivUp(numerator, difference, upper), lower) : mulDiv(numerator, difference, upper) / lower;
}

/** The amount of token1 between two prices. */
export function amount1Delta(a: bigint, b: bigint, liquidity: bigint, roundUp: boolean): bigint {
  const difference = a > b ? a - b : b - a;
  return roundUp ? mulDivUp(liquidity, difference, Q96) : mulDiv(liquidity, difference, Q96);
}

/** The price after `amountIn` goes in, without a fee. It rounds against the seller in both directions. */
export function nextSqrtPriceFromInput(
  sqrtPrice: bigint,
  liquidity: bigint,
  amountIn: bigint,
  zeroForOne: boolean,
): bigint {
  if (sqrtPrice === 0n || liquidity === 0n) fail("BAD_PRICE");
  if (!zeroForOne) return fit(sqrtPrice + mulDiv(amountIn, Q96, liquidity), MAX_U160);
  if (amountIn === 0n) return sqrtPrice;
  const numerator = liquidity << 96n;
  const product = amountIn * sqrtPrice;
  // The two forms round differently, and Uniswap picks one by overflow. Both have to stay.
  if (product <= MAX_U256 && numerator + product <= MAX_U256)
    return mulDivUp(numerator, sqrtPrice, numerator + product);
  return divUp(numerator, add(numerator / sqrtPrice, amountIn));
}
