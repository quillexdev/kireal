import { add, BPS, divUp, fail, mulDivUp, sub } from "./int.ts";
import type { Curve, CurveTrade } from "./types.ts";

/** Buys from a launch curve with `ethIn`, fee included. */
export function curveBuy({ x, y, k, feeBps }: Curve, ethIn: bigint): CurveTrade {
  if (feeBps < 0n || feeBps > BPS || x === 0n) fail("BAD_CURVE");
  const fee = mulDivUp(ethIn, feeBps, BPS);
  const newX = add(x, sub(ethIn, fee));
  const newY = divUp(k, newX);
  if (newY > y) fail("BAD_CURVE");
  return { x: newX, y: newY, fee, out: y - newY };
}

/** Sells `tokensIn` back into the same curve. `x0` is the virtual ETH that the curve started with. */
export function curveSell({ x, y, k, feeBps, x0 }: Curve & { x0: bigint }, tokensIn: bigint): CurveTrade {
  if (feeBps < 0n || feeBps > BPS || x0 === 0n) fail("BAD_CURVE");
  const newY = add(y, tokensIn);
  if (newY > k / x0) fail("EXCEEDS_CIRCULATING"); // k is x0 * y0, so this means newY > y0
  const newX = divUp(k, newY);
  if (newX > x) fail("BAD_CURVE");
  const gross = x - newX;
  const fee = mulDivUp(gross, feeBps, BPS);
  return { x: newX, y: newY, fee, out: gross - fee };
}
