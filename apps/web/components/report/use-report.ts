import { getJson, paths, type Report } from "@/lib/api";
import { type QueryOptions, useQuery } from "@/lib/query";

/** One published report. Everybody who shows it shares the question, so a new anchor reaches all of them at once. */
export const useReport = (hash: string, options: Omit<QueryOptions<Report>, "queryKey" | "queryFn">) =>
  useQuery({
    ...options,
    queryKey: ["report", hash],
    queryFn: ({ signal }) => getJson<Report>(paths.report(hash), { signal }),
  });
