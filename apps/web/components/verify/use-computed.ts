"use client";

import type { Hex } from "@kireal/engine";
import { getJson, paths, type Report } from "@/lib/api";
import { ApiError } from "@/lib/errors";
import { useQuery } from "@/lib/query";

/** Computes a report from its snapshot in this browser, as soon as the snapshot is there. */
export const useComputed = (run: number, snapshot: Uint8Array | undefined) =>
  useQuery({
    queryKey: ["computed", run],
    queryFn: async () => (await import("@/lib/engine")).recompute(snapshot ?? new Uint8Array(), () => {}),
    enabled: snapshot !== undefined,
    // The same file always gives the same report.
    staleTime: Number.POSITIVE_INFINITY,
    gcTime: 0,
    retry: false,
  });

/** What Kireal has published under a hash. */
export const useReport = (hash: Hex | null, initial: Report | null = null) =>
  useQuery({
    queryKey: ["report", hash],
    queryFn: ({ signal }) => getJson<Report>(paths.report(hash ?? ""), { signal }),
    enabled: hash !== null,
    ...(initial && { initialData: initial }),
  });
export const isMissing = (error: unknown) => error instanceof ApiError && error.code === "REPORT_NOT_FOUND";
