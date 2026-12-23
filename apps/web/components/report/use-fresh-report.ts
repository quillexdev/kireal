"use client";

import { useState } from "react";
import { type Asset, askForReport, getJson, paths, type Report } from "@/lib/api";
import { follow, type Stage } from "@/lib/follow";
import { invalidateQueries, useQuery } from "@/lib/query";

const START: Stage = { at: "reading", block: null, isLate: false };

/** Asks for a new report as soon as the page is open, or takes one that is less than 30 seconds old. */
export function useFreshReport(address: string, quote: Asset) {
  const [stage, setStage] = useState(START);
  const { data, error, isFetching, refetch } = useQuery({
    queryKey: ["fresh-report", address, quote],
    queryFn: async ({ signal }) => {
      setStage(START);
      try {
        const asked = await askForReport(address, quote, signal);
        const hash = "hash" in asked ? asked.hash : await follow(asked.jobId, setStage, signal);
        return await getJson<Report>(paths.report(hash), { signal });
      } finally {
        // Even without a report, the API may only know since then that there is such a token.
        invalidateQueries({ queryKey: ["token", address] });
        invalidateQueries({ queryKey: ["history", address] });
      }
    },
    staleTime: 30_000,
    retry: false,
  });
  return { report: data ?? null, error, stage: isFetching ? stage : null, again: () => void refetch() };
}
