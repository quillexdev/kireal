"use client";

import { useState } from "react";
import { type Asset, askForReport, getJson, paths, type Report } from "@/lib/api";
import { follow, type Stage } from "@/lib/follow";
import { invalidateQueries, useQuery } from "@/lib/query";
import { loadSections } from "./sections-later";

const START: Stage = { at: "reading", block: null, isLate: false };

/** Asks for a new report as soon as the page is open, or takes one that is less than 30 seconds old. */
export function useFreshReport(address: string, quote: Asset) {
  const [stage, setStage] = useState(START);
  const { data, error, isFetching, refetch } = useQuery({
    queryKey: ["fresh-report", address, quote],
    queryFn: async ({ signal }) => {
      setStage(START);
      // If this doesn't work, the page says so where it needs them.
      const sections = loadSections().catch(() => null);
      try {
        const asked = await askForReport(address, quote, signal);
        const hash = "hash" in asked ? asked.hash : await follow(asked.jobId, setStage, signal);
        const [report] = await Promise.all([getJson<Report>(paths.report(hash), { signal }), sections]);
        return report;
      } finally {
        // Even without a report, the API may only know since then that there is such a token.
        invalidateQueries({ queryKey: ["token", address] });
        invalidateQueries({ queryKey: ["history", address] });
        // The first page lists the newest reports.
        invalidateQueries({ queryKey: ["reports"] });
      }
    },
    staleTime: 30_000,
    retry: false,
  });
  return { report: data ?? null, error, stage: isFetching ? stage : null, again: () => void refetch() };
}
