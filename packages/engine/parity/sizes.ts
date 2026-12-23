import { type PoolState, type ReportData, sell } from "../src/index.ts";

/** What's wrong when the sizes of a report are compared with each other and with its pools. Null if nothing is. */
export function troubleWithSizes({ sizes }: Pick<ReportData, "sizes">, pools: readonly PoolState[]): string | null {
  let before = 0n;
  for (const { bps, amount, sold, out } of sizes) {
    if (sold > amount) return `A sale of ${bps} bps sells ${sold}, more than the ${amount} that were asked for`;
    if (out < before) return `A sale of ${bps} bps pays ${out}, less than the ${before} of a smaller one`;
    for (const [i, pool] of pools.entries()) {
      const alone = sell(pool, amount).out;
      if (alone > out) return `A sale of ${bps} bps pays ${out}, less than the ${alone} that pool ${i} pays alone`;
    }
    before = out;
  }
  return null;
}
