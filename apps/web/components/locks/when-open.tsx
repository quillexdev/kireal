"use client";

import type { ReactNode } from "react";
import { useConfig } from "@/components/site/providers";
import { ErrorState, Skeleton } from "@/components/ui/states";
import { type Config, getJson, paths } from "@/lib/api";
import { useQuery } from "@/lib/query";

/** Asks for the configuration again, together with the rest of the site, which waits for the same answer. */
function Waiting() {
  const { error, refetch } = useQuery({
    queryKey: ["config"],
    queryFn: ({ signal }) => getJson<Config>(paths.config(), { signal }),
  });
  return (
    <div className="sheet pt-10 pb-24 sm:pt-18">
      {error ? <ErrorState error={error} onRetry={() => void refetch()} /> : <Skeleton className="h-12 w-3/5" />}
    </div>
  );
}

/**
 * Everything about locks stands in one of these. Before Kireal's contracts are open it only says so, and it changes by
 * itself, because the site keeps asking for its configuration.
 */
export function WhenOpen({ children }: { readonly children: ReactNode }) {
  const config = useConfig();
  if (!config) return <Waiting />;
  if (config.locksOpen) return children;
  return (
    <div className="sheet py-18 sm:py-30">
      <h1 className="max-w-[20em] text-30 tracking-[-0.015em] sm:text-42">Locks aren't live on this network yet.</h1>
      <p className="measure mt-4 text-17 text-muted sm:text-22">This page changes by itself when they are.</p>
    </div>
  );
}
