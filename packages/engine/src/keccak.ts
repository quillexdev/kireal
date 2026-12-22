import { keccak_256 } from "@noble/hashes/sha3.js";
import type { Hex } from "./types.ts";

const DIGITS = "0123456789abcdef";

export function toHex(bytes: Uint8Array): Hex {
  let text = "";
  for (const byte of bytes) text += `${DIGITS[byte >> 4]}${DIGITS[byte & 15]}`;
  return `0x${text}`;
}
/** Ethereum's Keccak-256, which is not the same as SHA3-256. */
export function keccak256(bytes: Uint8Array): Hex {
  return toHex(keccak_256(bytes));
}
