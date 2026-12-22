"use client";

import { QueryClient, QueryClientProvider, useQuery } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import { createContext, type ReactNode, use, useEffect, useMemo, useRef, useState } from "react";
import { type Config, getJson, paths } from "@/lib/api";
import { canRetry } from "@/lib/errors";
import { site } from "@/lib/site";

const ConfigContext = createContext<Config | null>(null);
/** What is open and where the contracts are. Null until the API has said it once. */
export const useConfig = () => use(ConfigContext);

/** Whether the server means the same contracts as this site. If it doesn't, nobody may send a transaction. */
export function isSameChain(config: Config): boolean {
  const { math, locks, reports } = config.contracts;
  return (
    config.chainId === site.chainId &&
    math === site.contracts.math &&
    locks === site.contracts.locks &&
    reports === site.contracts.reports
  );
}

interface ProvidersProps {
  readonly config: Config | null;
  /** Opens the locks for Kireal's own tests on mainnet, before everybody else may use them. */
  readonly preview: boolean;
  readonly children: ReactNode;
}

function ConfigProvider({ config: initial, preview, children }: ProvidersProps) {
  const router = useRouter();
  const { data = null } = useQuery({
    queryKey: ["config"],
    queryFn: ({ signal }) => getJson<Config>(paths.config(), { signal }),
    ...(initial && { initialData: initial }),
    staleTime: 10_000,
    refetchInterval: 30_000,
  });
  // The server decides what a closed site shows, so it has to render again when something opens.
  const open = data ? `${data.siteOpen} ${data.contractsReady} ${data.locksOpen}` : null;
  const shown = useRef(open);
  useEffect(() => {
    if (open !== null && shown.current !== null && shown.current !== open) router.refresh();
    shown.current = open;
  }, [open, router]);
  const config = useMemo(() => (data && preview ? { ...data, locksOpen: data.contractsReady } : data), [data, preview]);
  return <ConfigContext value={config}>{children}</ConfigContext>;
}

export function Providers({ config, preview, children }: ProvidersProps) {
  const [client] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: {
            staleTime: 5_000,
            refetchOnWindowFocus: false,
            retry: (count, error) => count < 2 && canRetry(error),
          },
        },
      }),
  );
  return (
    <QueryClientProvider client={client}>
      <ConfigProvider config={config} preview={preview}>
        {children}
      </ConfigProvider>
    </QueryClientProvider>
  );
}
