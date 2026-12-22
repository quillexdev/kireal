import type { Address } from "@kireal/engine";

/**
 * The last 14 bits of a hook's address are its permissions. With beforeSwap (7) or afterSwap (6) it runs in every
 * swap, and with two more (3 and 2) it may change the amounts there.
 */
const IN_SWAPS = (1n << 7n) | (1n << 6n) | (1n << 3n) | (1n << 2n);

/**
 * Whether the engine can't compute this pool, because its hook takes part in swaps. It may change the fee or the
 * amounts, and one that can't do that may still refuse (docs/04 section 2).
 */
export function hookChangesSwaps(hook: Address): boolean {
  return (BigInt(hook) & IN_SWAPS) !== 0n;
}
