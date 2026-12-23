"use client";

import type { Hex } from "@kireal/engine";
import { useMemo } from "react";
import { HashCompare, RecomputePanel } from "@/components/report/recompute";
import { Facts, Section } from "@/components/ui/section";
import { EmptyState, ErrorState } from "@/components/ui/states";
import { StepProgress } from "@/components/ui/steps";
import { getSnapshot, type Report } from "@/lib/api";
import { headOf, type SnapshotHead } from "@/lib/inputs";
import { useQuery } from "@/lib/query";
import { OUTCOMES, outcomeOf } from "@/lib/recomputed";
import { Answer, IssueLink } from "./answer";
import { InputCheck } from "./input-check-later";
import { Anchored, AssetText, blockText, OpenReport, TokenText } from "./subject";
import { isMissing, useComputed, useReport } from "./use-computed";

interface ReportCheckProps {
  /** Every question has another number, also if it's about the same report. */
  readonly run: number;
  readonly hash: Hex;
  readonly initial: Report | null;
  readonly node: string;
  readonly onNode: (node: string) => void;
}

/** Computes a published report again, from the inputs that were published with it. */
export function ReportCheck({ run, hash, initial, node, onNode }: ReportCheckProps) {
  const published = useReport(hash, initial);
  const report = published.data;
  const download = useQuery({
    queryKey: ["snapshot", run],
    queryFn: ({ signal }) => getSnapshot(hash, signal),
    enabled: report !== undefined,
    staleTime: Number.POSITIVE_INFINITY,
    gcTime: 0,
  });
  const snapshot = download.data;
  const computed = useComputed(run, snapshot);
  const outcome = report && computed.data ? outcomeOf(report, computed.data) : null;
  const isMatch = outcome === "match";
  const head = useMemo(() => (isMatch && snapshot ? headOf(snapshot) : null), [isMatch, snapshot]);

  if (!report) {
    if (isMissing(published.error)) {
      return (
        <div className="mb-12">
          <EmptyState title="No published report has this hash.">
            Check that you copied all of it. If you have the report's snapshot file, choose that instead.
          </EmptyState>
        </div>
      );
    }
    return (
      <div className="mb-12">
        {published.error ? (
          <ErrorState error={published.error} onRetry={() => void published.refetch()} />
        ) : (
          <StepProgress label="Finding the report" steps={[{ text: "Looking for the report", state: "running" }]} />
        )}
      </div>
    );
  }
  const error = download.error ?? computed.error;
  const retry = () => void (download.error ? download : computed).refetch();
  return (
    <>
      {/* As high as the answer, so that nothing below it jumps. */}
      <div className="mb-10 min-h-64 sm:min-h-44">
        {outcome ? (
          <>
            <Answer isMatch={isMatch}>{OUTCOMES[outcome]}</Answer>
            <HashCompare published={hash} computed={computed.data?.hash ?? null} />
            {!isMatch && <IssueLink title={`Report ${hash} doesn't match`}>Open an issue</IssueLink>}
          </>
        ) : (
          <RecomputePanel
            report={report}
            state={error ? { at: "failed", error } : snapshot ? { at: "running", progress: 0 } : { at: "downloading" }}
            onRetry={retry}
          />
        )}
      </div>
      <Section title="The report">
        <ReportFacts report={report} head={head} />
      </Section>
      {head && snapshot && (
        <InputCheck report={report} block={head.block} snapshot={snapshot} node={node} onNode={onNode} />
      )}
    </>
  );
}

interface ReportFactsProps {
  readonly report: Report;
  /** What the computed file itself says. It counts more than what the API says about the file. */
  readonly head: SnapshotHead | null;
}

function ReportFacts({ report, head }: ReportFactsProps) {
  const { hash, token, quote, anchors } = report;
  const { block, time } = head ?? { block: Number(report.blockNumber), time: report.blockTime };
  const first = anchors.find((anchor) => anchor.first) ?? anchors[0];
  return (
    <>
      <Facts
        items={[
          ["Token", <TokenText key="token" address={head?.token ?? token.address} symbol={token.symbol} />],
          ["Sold for", head ? <AssetText key="asset" address={head.quote} symbol={quote.asset} /> : quote.asset],
          ["Block", blockText(block, time)],
          first ? ["On chain", <Anchored key="anchor" by={first.by} at={first.at} />] : null,
        ]}
      />
      <OpenReport hash={hash} />
    </>
  );
}
