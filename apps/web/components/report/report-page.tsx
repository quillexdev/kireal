"use client";

import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { AddressChip } from "@/components/ui/address";
import { ErrorState, Skeleton } from "@/components/ui/states";
import { getJson, paths, type Report } from "@/lib/api";
import { countText, momentText, symbolOf } from "@/lib/format";
import { ReportSheet } from "./report-sheet";

/** One report, as it was made. Only its anchors can still grow. */
export function ReportPage({ hash, initial }: { readonly hash: string; readonly initial: Report | null }) {
  const { data: report, error, refetch } = useQuery({
    queryKey: ["report", hash],
    queryFn: ({ signal }) => getJson<Report>(paths.report(hash), { signal }),
    ...(initial && { initialData: initial }),
  });
  if (!report) {
    return (
      <div className="sheet py-12 pb-24">
        {error ? <ErrorState error={error} onRetry={() => void refetch()} /> : <Skeleton className="h-12 w-4/5" />}
      </div>
    );
  }
  const { token, blockNumber, blockTime } = report;
  return (
    <div className="pt-8 sm:pt-12">
      <div className="sheet">
        <h1 className="flex flex-wrap items-baseline gap-x-3 text-22">
          <bdi>{symbolOf(token)}</bdi>
          {token.name && <bdi className="font-normal text-muted">{token.name}</bdi>}
        </h1>
        <p className="text-15 text-muted">
          <AddressChip value={token.address} what="token address" place="token" />
        </p>
        <p className="mt-4 border-line-strong border-l-2 py-1 pl-4 text-15">
          This is a snapshot from block {countText(Number(blockNumber))}, {momentText(blockTime)}.{" "}
          <Link href={`/t/${token.address}`} className="link inline-block py-2">
            See the latest
          </Link>
        </p>
      </div>
      <div className="mt-8 sm:mt-10">
        <ReportSheet report={report} />
      </div>
    </div>
  );
}
