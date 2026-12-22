import { mulDiv } from "./int.ts";

/** How much of `total` has vested at time `t`. Times are Unix seconds. */
export function vested(total: bigint, start: bigint, cliff: bigint, duration: bigint, t: bigint): bigint {
  if (t < cliff || t < start) return 0n;
  const elapsed = t - start;
  if (elapsed >= duration) return total;
  return mulDiv(total, elapsed, duration);
}
