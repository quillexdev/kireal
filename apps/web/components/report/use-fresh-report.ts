"use client";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { type Asset, askForReport, getJson, type Job, paths, type Report } from "@/lib/api";
import { ApiError } from "@/lib/errors";

export interface Stage {
  readonly at: "reading" | "computing" | "checking";
  readonly block: string | null;
}

const pause = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener("abort", () => {
      clearTimeout(timer);
      reject(signal.reason);
    });
  });

/** Follows a job until there is a report, or a reason why there is none. */
async function follow(id: string, onStage: (stage: Stage) => void, signal: AbortSignal): Promise<string> {
  for (let wait = 500; ; wait = Math.min(1_500, wait * 1.2)) {
    const { state, hash, error, blockNumber } = await getJson<Job>(paths.job(id), { signal });
    if (state === "done" && hash) return hash;
    if (state === "failed" && error) throw new ApiError(error.code, 200, id, null, error.v2Pair, error.message);
    if (state === "computing" || state === "checking") onStage({ at: state, block: blockNumber });
    else onStage({ at: "reading", block: blockNumber });
    await pause(wait, signal);
  }
}

/** Asks for a new report as soon as the page is open, or takes one that is less than 30 seconds old. */
export function useFreshReport(address: string, quote: Asset) {
  const client = useQueryClient();
  const [stage, setStage] = useState<Stage>({ at: "reading", block: null });
  const { data, error, isFetching, refetch } = useQuery({
    queryKey: ["fresh-report", address, quote],
    queryFn: async ({ signal }) => {
      setStage({ at: "reading", block: null });
      const asked = await askForReport(address, quote, signal);
      const hash = "hash" in asked ? asked.hash : await follow(asked.jobId, setStage, signal);
      const report = await getJson<Report>(paths.report(hash), { signal });
      void client.invalidateQueries({ queryKey: ["token", address] });
      void client.invalidateQueries({ queryKey: ["history", address] });
      return report;
    },
    staleTime: 30_000,
    retry: false,
  });
  return { report: data ?? null, error, stage: isFetching ? stage : null, again: () => void refetch() };
}
