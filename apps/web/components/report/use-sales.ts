"use client";

import { useQuery } from "@tanstack/react-query";
import { getSnapshot, type Report } from "@/lib/api";
import { openPools, sell } from "@/lib/engine";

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
      await openPools(hash, await getSnapshot(hash, signal), reference);
      return true;
    },
    enabled: wanted,
    staleTime: Number.POSITIVE_INFINITY,
    gcTime: Number.POSITIVE_INFINITY,
  });
  const sales = useQuery({
    queryKey: ["sales", hash, ...amounts.map(String)],
    queryFn: () => sell(hash, amounts),
    enabled: wanted && opened.data === true,
    staleTime: Number.POSITIVE_INFINITY,
    // The last numbers stay until the new ones are there.
    placeholderData: (previous) => previous,
  });
  return {
    sales: sales.data,
    error: opened.error ?? sales.error,
    isSettled: sales.isSuccess && !sales.isPlaceholderData,
  };
}
