"use client";

import { useState } from "react";
import { getSnapshot, type Report } from "@/lib/api";
import { useQuery } from "@/lib/query";

/** Stands next to such numbers if the token also has pools that aren't in them. */
export const WITHOUT_HOOKED = "Pools with a hook don't count here, because only Uniswap's quoter can price them.";

/**
 * What the pools of a report would pay for any amounts. The browser computes it from the same snapshot, so it only knows
 * the pools that the engine can compute.
 */
export function useSales(report: Report, amounts: readonly bigint[]) {
  const { hash, reference, pools } = report;
  const wanted = amounts.length > 0 && pools.length > 0;
  const opened = useQuery({
    queryKey: ["pools", hash],
    queryFn: async ({ signal }) => {
      const [{ openPools }, snapshot] = await Promise.all([import("@/lib/engine"), getSnapshot(hash, signal)]);
      await openPools(hash, snapshot, reference);
      return true;
    },
    enabled: wanted,
    staleTime: Number.POSITIVE_INFINITY,
    gcTime: Number.POSITIVE_INFINITY,
  });
  const sales = useQuery({
    queryKey: ["sales", hash, ...amounts.map(String)],
    queryFn: async () => (await import("@/lib/engine")).sell(hash, amounts),
    enabled: wanted && opened.data === true,
    staleTime: Number.POSITIVE_INFINITY,
  });
  // The last numbers stay until the new ones are there.
  const [last, setLast] = useState(sales.data);
  if (sales.data && sales.data !== last) setLast(sales.data);
  const error = opened.error ?? sales.error;
  return { sales: sales.data ?? (error === null ? last : undefined), error };
}
