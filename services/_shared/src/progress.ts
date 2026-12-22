/** An index that is at most this many blocks behind is complete for a reader. On mainnet these are two minutes. */
const NEARLY = 1_200n;

/** How much of the chain's history has been searched for pools. It only says 100 if nothing is missing. */
export function percentRead(first: bigint, read: bigint, head: bigint): number {
  if (head - read <= NEARLY) return 100;
  if (read <= first) return 0;
  return Math.min(99, Number(((read - first) * 100n) / (head - first)));
}
