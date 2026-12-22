import { type EngineCode, KirealError } from "./errors.ts";

export const MAX_U128 = (1n << 128n) - 1n;
export const MAX_U160 = (1n << 160n) - 1n;
export const MAX_U256 = (1n << 256n) - 1n;
export const MAX_I256 = (1n << 255n) - 1n;
export const Q96 = 1n << 96n;
export const PIPS = 1_000_000n;
export const BPS = 10_000n;

export function fail(code: EngineCode): never {
  throw new KirealError(code);
}

/** Returns `value` when Solidity could hold it in the type whose maximum is `max`. Nothing is ever cut off. */
export function fit(value: bigint, max: bigint): bigint {
  return value >= 0n && value <= max ? value : fail("OVERFLOW");
}
export function add(a: bigint, b: bigint): bigint {
  return fit(a + b, MAX_U256);
}
export function sub(a: bigint, b: bigint): bigint {
  return fit(a - b, MAX_U256);
}

/** floor(a * b / d). The product may be larger than 256 bits, the result may not. */
export function mulDiv(a: bigint, b: bigint, d: bigint): bigint {
  if (d === 0n) fail("DIV_ZERO");
  return fit((a * b) / d, MAX_U256);
}
/** ceil(a * b / d) */
export function mulDivUp(a: bigint, b: bigint, d: bigint): bigint {
  if (d === 0n) fail("DIV_ZERO");
  return fit((a * b + d - 1n) / d, MAX_U256);
}
/** ceil(a / b) */
export function divUp(a: bigint, b: bigint): bigint {
  if (a === 0n) return 0n;
  if (b === 0n) fail("DIV_ZERO");
  return (a - 1n) / b + 1n;
}
