import { divUp } from "./int.ts";
import { sell } from "./sell.ts";
import type { Leg, PoolState, Route } from "./types.ts";

export const SLICES = 64n;
const NOTHING: Leg = { used: 0n, out: 0n };

function total(legs: readonly Leg[]): Route {
  let used = 0n;
  let out = 0n;
  for (const leg of legs) {
    used += leg.used;
    out += leg.out;
  }
  return { legs, used, out };
}
function asOneSwap(pool: PoolState, amount: bigint): Leg {
  if (amount === 0n) return NOTHING;
  const { used, out } = sell(pool, amount);
  return { used, out };
}

/** Splits a sale across pools in 64 slices, then prices each pool's share as one swap from the starting state. */
export function route(pools: readonly PoolState[], amount: bigint): Route {
  const [only] = pools;
  if (only && pools.length === 1) return total([asOneSwap(only, amount)]);

  const states = [...pools];
  const shares = pools.map(() => 0n);
  const quotes: (ReturnType<typeof sell> | null)[] = pools.map(() => null);
  const slice = divUp(amount, SLICES);
  let left = amount;
  let size = 0n;
  while (left > 0n) {
    let next = slice;
    if (left < next) next = left;
    if (next !== size) {
      size = next;
      quotes.fill(null);
    }
    let best = -1;
    let bestQuote: ReturnType<typeof sell> | null = null;
    // Only the pool that took the last slice has changed, so every other quote still holds.
    for (const [i, state] of states.entries()) {
      const quote = quotes[i] ?? sell(state, size);
      quotes[i] = quote;
      if (quote.out > 0n && (bestQuote === null || quote.out > bestQuote.out)) {
        best = i;
        bestQuote = quote;
      }
    }
    if (bestQuote === null) break;
    states[best] = bestQuote.state;
    shares[best] = (shares[best] ?? 0n) + bestQuote.used;
    left -= bestQuote.used;
    quotes[best] = null;
  }

  let chosen = total(pools.map((pool, i) => asOneSwap(pool, shares[i] ?? 0n)));
  // Never do worse than sending everything to one pool. The split wins a tie, then the lowest index.
  for (const [i, pool] of pools.entries()) {
    const leg = asOneSwap(pool, amount);
    if (leg.out > chosen.out) chosen = total(pools.map((_, j) => (i === j ? leg : NOTHING)));
  }
  return chosen;
}
