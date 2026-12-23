import { keccak256 } from "@kireal/engine";

/** Capitals in an address are a checksum (EIP-55). If they don't fit, some character isn't what it was. */
export function isMistyped(address: string): boolean {
  const digits = address.trim().slice(2);
  const plain = digits.toLowerCase();
  if (digits === plain || digits === digits.toUpperCase()) return false;
  const hash = keccak256(new TextEncoder().encode(plain)).slice(2);
  return [...plain].some((char, i) => digits[i] !== ((hash[i] as string) >= "8" ? char.toUpperCase() : char));
}
