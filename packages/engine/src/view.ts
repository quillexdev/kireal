import { spotPriceDecimal } from "./format.ts";
import type { PoolState, ReportData, Snapshot } from "./types.ts";

/**
 * Everything that the two files of a report say, in the form of the API. The API builds its answers on this, and a
 * browser that computes a report again compares the numbers that it shows with it.
 */
export function viewOf({ token, quote, ...snapshot }: Snapshot, data: ReportData) {
  const price = (pool: Pick<PoolState, "sqrtPrice" | "zeroForOne">) =>
    spotPriceDecimal(pool, token.decimals, quote.decimals);
  return {
    snapshotHash: data.snapshotHash,
    blockNumber: String(snapshot.block),
    blockTime: Number(snapshot.timestamp),
    token: { address: token.address, decimals: token.decimals },
    // ETH has no address.
    quote: { asset: BigInt(quote.address) === 0n ? "ETH" : "USDG", decimals: quote.decimals },
    supply: String(snapshot.supply),
    sellable: String(data.sellable),
    face: String(data.face),
    reference: data.reference,
    excluded: snapshot.excluded.map(({ address, reason, amount }) => ({ address, reason, amount: String(amount) })),
    pools: snapshot.pools.map((pool, index) => ({
      index,
      kind: pool.kind,
      id: pool.id,
      feePips: Number(pool.fee),
      spotPrice: price(pool),
    })),
    hookedPools: snapshot.hooked.map((pool, index) => ({ index, id: pool.id, spotPrice: price(pool) })),
    sizes: data.sizes.map(({ bps, amount, faceValue, sold, out, legs, quotes, best }) => ({
      bps,
      amount: String(amount),
      faceValue: String(faceValue),
      engine: {
        sold: String(sold),
        out: String(out),
        legs: legs.map((leg) => ({ pool: leg.pool, sold: String(leg.sold), out: String(leg.out) })),
      },
      quotes: quotes.map((quoted) => ({ pool: quoted.hook, out: String(quoted.out) })),
      best: { source: best.source, pool: best.index, out: String(best.out) },
    })),
  } as const;
}
export type ReportView = ReturnType<typeof viewOf>;
