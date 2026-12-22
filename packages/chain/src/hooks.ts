import type { Address } from "@kireal/engine";

/** The last 14 bits of a hook's address are its permissions. These three let it change what a swap gives. */
const BEFORE_SWAP = 1n << 7n;
const BEFORE_SWAP_CHANGES_AMOUNTS = 1n << 3n;
const AFTER_SWAP_CHANGES_AMOUNTS = 1n << 2n;

/** Whether the engine can't compute this pool, because its hook may change the fee or the amounts (docs/04 section 2). */
export function hookChangesSwaps(hook: Address): boolean {
  return (BigInt(hook) & (BEFORE_SWAP | BEFORE_SWAP_CHANGES_AMOUNTS | AFTER_SWAP_CHANGES_AMOUNTS)) !== 0n;
}
