import { fail, MAX_U256 } from "./int.ts";
import type { Address, Hex } from "./types.ts";

const UNSIGNED = /^(0|[1-9][0-9]{0,77})$/;
const SIGNED = /^(0|-?[1-9][0-9]{0,38})$/;
const ADDRESS = /^0x[0-9a-f]{40}$/;
const WORD = /^0x[0-9a-f]{64}$/;

/** An unsigned 256-bit decimal without leading zeros. */
export function readUint(text: string): bigint {
  if (!UNSIGNED.test(text)) fail("BAD_NUMBER");
  const value = BigInt(text);
  return value <= MAX_U256 ? value : fail("BAD_NUMBER");
}
export function readInt(text: string): bigint {
  return SIGNED.test(text) ? BigInt(text) : fail("BAD_NUMBER");
}
/** An unsigned number that is at most `max`. */
export function readSmall(text: string, max: number): number {
  const value = readUint(text);
  return value <= BigInt(max) ? Number(value) : fail("BAD_NUMBER");
}
export function readAddress(text: string): Address {
  return ADDRESS.test(text) ? (text as Address) : fail("BAD_ADDRESS");
}
export function readWord(text: string): Hex {
  return WORD.test(text) ? (text as Hex) : fail("BAD_ADDRESS");
}
