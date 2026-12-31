"use client";

import { useRouter } from "next/navigation";
import { createContext, type ReactNode, use, useEffect, useMemo } from "react";
import { later } from "@/components/ui/later";
import { type Config, getJson, paths } from "@/lib/api";
import { useQuery } from "@/lib/query";
import { isSiteOpen, site } from "@/lib/site";

const ConfigContext = createContext<Config | null>(null);
/** What is open and where the contracts are. Null until the API has said it once. */
export const useConfig = () => use(ConfigContext);
/** Whether this visitor may see the whole site. Null as long as nobody knows. */
export const useSiteOpen = () => isSiteOpen(useConfig());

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

interface IfOpenProps {
  /** Stands here until the site opens. */
  readonly closed: ReactNode;
  /** Stands here as long as nobody knows whether it's open. */
  readonly unknown: ReactNode;
  readonly children: ReactNode;
}
/** The server draws all three, so that the scripts of a page only have to choose. */
export function IfOpen({ closed, unknown, children }: IfOpenProps) {
  const isOpen = useSiteOpen();
  if (isOpen === null) return unknown;
  return isOpen ? children : closed;
}
/** Only needed if the server hasn't heard from the API, so its code comes later. */
export const NobodyKnows = later(
  () => import("./nobody-knows").then((module) => module.NobodyKnows),
  ({ waiting }) => waiting,
);

/** The part of it that the server looks at too when it draws a page. */
const openingOf = ({ siteOpen, contractsReady, locksOpen }: Config) => `${siteOpen} ${contractsReady} ${locksOpen}`;
/** An answer that takes longer than this counts as none. */
const PATIENCE_MS = 8_000;
/** Longer than the server keeps an answer of the API. */
const ONCE_MORE_MS = 6_000;

interface ProvidersProps {
  /** What the server knew when it drew this page. Null if it knew nothing. */
  readonly config: Config | null;
  /** That was some time ago, so the browser asks at once. */
  readonly isOld: boolean;
  /** The router can't refresh a page without an address of its own. It would load everything again, over and over. */
  readonly isLost: boolean;
  /** Opens everything for Kireal's own tests on mainnet, before everybody else may use it. */
  readonly preview: boolean;
  readonly children: ReactNode;
}

export function Providers({ config: drawn, isOld, isLost, preview, children }: ProvidersProps) {
  const router = useRouter();
  const { data = null } = useQuery({
    queryKey: ["config"],
    queryFn: () => getJson<Config>(paths.config(), { signal: AbortSignal.timeout(PATIENCE_MS) }),
    ...(drawn && { initialData: drawn, ...(isOld && { initialDataUpdatedAt: 0 }) }),
    staleTime: 10_000,
    refetchInterval: 30_000,
    // As long as nobody knows what is open, people wait for this answer. The next question comes soon anyway.
    retry: 1,
  });
  // If the server knew something else, or nothing, it has to draw the page again. It may still have the old answer for
  // some seconds, so there's a second time.
  const now = data && openingOf(data);
  const isNews = now !== (drawn && openingOf(drawn));
  useEffect(() => {
    if (isLost || now === null || !isNews) return;
    router.refresh();
    const timer = setTimeout(() => router.refresh(), ONCE_MORE_MS);
    return () => clearTimeout(timer);
  }, [now, isNews, isLost, router]);
  const config = useMemo(
    () => (data && preview ? { ...data, siteOpen: true, locksOpen: data.contractsReady } : data),
    [data, preview],
  );
  return <ConfigContext value={config}>{children}</ConfigContext>;
}
