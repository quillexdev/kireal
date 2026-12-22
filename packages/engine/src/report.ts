import { encodeAscii } from "./ascii.ts";
import { BPS, mulDiv } from "./int.ts";
import { keccak256 } from "./keccak.ts";
import { route } from "./route.ts";
import { sell, spotValue } from "./sell.ts";
import { parseSnapshot, SIZES, sellableSupply } from "./snapshot.ts";
import type { Hex, HookedPool, PoolState, Progress, Route } from "./types.ts";

const EMPTY: Route = { legs: [], used: 0n, out: 0n };

/** The largest size that the quoter answered. */
function deepestQuote(pool: HookedPool): bigint {
  let last = 0n;
  for (const out of pool.quotes.values()) last = out;
  return last;
}

/** Computes a `kireal-result,1` file from a snapshot file. The hash of the result is the report's identity. */
export function computeReport(
  bytes: Uint8Array,
  onProgress?: (progress: Progress) => void,
): { result: Uint8Array; hash: Hex } {
  const snapshot = parseSnapshot(bytes);
  const { pools, hooked } = snapshot;
  const sellable = sellableSupply(snapshot);
  const total = SIZES.length + 1;

  // The reference price comes from the pool that gives the most for the whole supply. A pool with a hook counts with
  // its largest quoted size. The earlier pool wins a tie.
  let reference: Pick<PoolState, "sqrtPrice" | "zeroForOne"> | null = null;
  let name = "";
  let most = -1n;
  for (const [i, pool] of pools.entries()) {
    const { out } = sell(pool, sellable);
    if (out > most) {
      most = out;
      reference = pool;
      name = `p${i}`;
    }
  }
  for (const [i, pool] of hooked.entries()) {
    const out = deepestQuote(pool);
    if (out > most) {
      most = out;
      reference = pool;
      name = `h${i}`;
    }
  }
  if (reference === null) throw new Error("A parsed snapshot always has a pool");
  const face = spotValue(reference, sellable);
  onProgress?.({ done: 1, total });

  const rows: string[] = [];
  for (const [n, bps] of SIZES.entries()) {
    const amount = mulDiv(sellable, BigInt(bps), BPS);
    const sale = pools.length > 0 ? route(pools, amount) : EMPTY;
    rows.push(`s,${bps},${amount},${sale.used},${sale.out},${spotValue(reference, amount)}`);
    for (const [i, leg] of sale.legs.entries()) if (leg.used > 0n) rows.push(`l,${bps},${i},${leg.used},${leg.out}`);
    let best = pools.length > 0 ? "engine" : "none";
    let top = sale.out;
    for (const [i, pool] of hooked.entries()) {
      const quote = pool.quotes.get(bps);
      if (quote === undefined) continue;
      rows.push(`q,${bps},${i},${quote}`);
      if (quote > top || best === "none") {
        best = `h${i}`;
        top = quote;
      }
    }
    rows.push(`b,${bps},${best},${top}`);
    onProgress?.({ done: n + 2, total });
  }

  const lines = [
    "kireal-result,1",
    `snapshot,${keccak256(bytes)}`,
    `sellable,${sellable}`,
    `reference,${name}`,
    `face,${face}`,
    ...rows,
    `end,${rows.length}`,
  ];
  const result = encodeAscii(`${lines.join("\n")}\n`);
  return { result, hash: keccak256(result) };
}
