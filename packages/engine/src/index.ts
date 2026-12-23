/** Kireal's engine. It runs in browsers and in Node.js, and uses no network, clock or platform API. */
export { amount0Delta, amount1Delta, nextSqrtPriceFromInput } from "./amounts.ts";
export { decodeAscii, encodeAscii } from "./ascii.ts";
export { fitsType, MATH_CALLS, type MathCall, type Parameter, type SolidityType, type Value } from "./calls.ts";
export { curveBuy, curveSell } from "./curve.ts";
export {
  API_CODES,
  type ApiCode,
  ENGINE_EXIT,
  type EngineCode,
  type ErrorCode,
  isApiCode,
  isEngineCode,
  KirealError,
} from "./errors.ts";
export { BPS, MAX_U128, MAX_U256, mulDiv, mulDivUp, PIPS, Q96 } from "./int.ts";
export { keccak256, toHex } from "./keccak.ts";
export { parseResult } from "./parse-result.ts";
export { computeReport } from "./report.ts";
export { route, SLICES } from "./route.ts";
export { sell, spotValue } from "./sell.ts";
export { MAX_POOLS, MAX_TICKS, parseSnapshot, SIZES, sellableSupply, writeSnapshot } from "./snapshot.ts";
export { swapStep } from "./step.ts";
export {
  MAX_SQRT_PRICE,
  MAX_TICK,
  MIN_SQRT_PRICE,
  MIN_TICK,
  nextBoundary,
  sqrtPriceAtTick,
  tickAtSqrtPrice,
} from "./ticks.ts";
export type * from "./types.ts";
export { vested } from "./vesting.ts";
export { type ReportView, viewOf } from "./view.ts";
