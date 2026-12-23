"use client";

import { ENGINE_EXIT, type EngineCode, type Hex } from "@kireal/engine";
import { type ReactNode, useMemo } from "react";
import { useConfig } from "@/components/site/providers";
import { Button } from "@/components/ui/button";
import { CopyButton } from "@/components/ui/copy";
import { Facts, Section } from "@/components/ui/section";
import { ErrorState, Skeleton } from "@/components/ui/states";
import { type StepLine, StepProgress } from "@/components/ui/steps";
import { bytesText } from "@/lib/format";
import { headOf } from "@/lib/inputs";
import { useQuery } from "@/lib/query";
import { networkName, site } from "@/lib/site";
import { Answer } from "./answer";
import { InputCheck } from "./input-check-later";
import { Anchored, AssetText, blockText, OpenReport, TokenText } from "./subject";
import { isMissing, useComputed, useReport } from "./use-computed";

interface FileCheckProps {
  /** No other file or report has the same number. */
  readonly run: number;
  readonly name: string;
  readonly snapshot: Uint8Array<ArrayBuffer>;
  readonly node: string;
  readonly onNode: (node: string) => void;
}

/** Computes the report of a snapshot file, and looks for it in Kireal and on the chain. */
export function FileCheck({ run, name, snapshot, node, onNode }: FileCheckProps) {
  const config = useConfig();
  const computed = useComputed(run, snapshot);
  const { hash = null, code } = computed.data ?? {};
  const published = useReport(hash);
  const report = published.data ?? null;
  const head = useMemo(() => (hash ? headOf(snapshot) : null), [hash, snapshot]);
  const isOwnChain = head?.chainId === site.chainId;
  const canAsk = isOwnChain && config?.contractsReady === true;

  let answer: ReactNode;
  if (code) answer = <Answer isMatch={false}>{REFUSALS[ENGINE_EXIT[code]]}</Answer>;
  else if (report) answer = <Answer isMatch>Kireal has published this report.</Answer>;
  else if (isMissing(published.error)) {
    answer = (
      <Answer isMatch={false}>
        No published report has this hash.{" "}
        <span className="text-muted">
          {isOwnChain
            ? "Kireal never published it, or somebody changed the file."
            : `The file is from another chain, and this site only has reports from ${networkName}.`}
        </span>
      </Answer>
    );
  } else {
    const failed = computed.error ? computed : published.error ? published : null;
    const steps: readonly StepLine[] = [
      { text: `Running the pools at 8 sizes (${bytesText(snapshot.length)})`, state: hash ? "done" : "running" },
      { text: "Looking for the report", state: hash ? "running" : "waiting" },
    ];
    answer = failed ? (
      <ErrorState error={failed.error} onRetry={() => void failed.refetch()} />
    ) : (
      <StepProgress label="Computing the file" steps={steps} />
    );
  }
  return (
    <>
      {/* As high as the answer, so that nothing below it jumps. */}
      <div className="mb-10 min-h-32">{answer}</div>
      <Section title="The file">
        <Facts
          items={[
            ["Name", <bdi key="name">{name}</bdi>],
            hash && [
              "Report hash",
              <span key="hash" className="flex items-center">
                <span className="break-all font-mono text-13">{hash}</span>
                <CopyButton text={hash} what="report hash" />
              </span>,
            ],
            head && !isOwnChain && ["Chain", String(head.chainId)],
            head && ["Token", <TokenText key="token" address={head.token} symbol={report?.token.symbol ?? null} />],
            head && ["Sold for", <AssetText key="asset" address={head.quote} symbol={report?.quote.asset ?? null} />],
            head && ["Block", blockText(head.block, head.time)],
            hash && canAsk && ["On chain", <OnChain key="chain" hash={hash} />],
          ]}
        />
        {report && <OpenReport hash={report.hash} />}
      </Section>
      {report && head && (
        <InputCheck report={report} block={head.block} snapshot={snapshot} node={node} onNode={onNode} />
      )}
    </>
  );
}

/** What it means that the engine can't compute a file, by the kind of the problem. */
const REFUSALS: Record<(typeof ENGINE_EXIT)[EngineCode], string> = {
  2: "This snapshot isn't written correctly, so it can't be computed. The file was changed, or only a part of it was saved.",
  3: "The numbers in this snapshot don't fit together, so it can't be computed. The file was changed.",
  4: "No token in this snapshot can be sold, so there's nothing to compute.",
};

/** Who has put the hash of a report on the chain, straight from the contract. */
function OnChain({ hash }: { readonly hash: Hex }) {
  const { data, error, refetch } = useQuery({
    queryKey: ["anchor", hash],
    queryFn: async () => {
      const { createRpc, firstAnchor } = await import("@/lib/chain");
      return firstAnchor(createRpc([site.rpcUrl]), site.contracts.reports, hash);
    },
  });
  if (data) return <Anchored by={data.by} at={data.at} />;
  if (data === null) return "Nobody has anchored it on chain.";
  if (!error) return <Skeleton className="my-1 h-4 w-64" />;
  return (
    <span className="flex flex-wrap items-center gap-x-5">
      The chain couldn't be asked.
      <Button variant="quiet" className="-my-3" onClick={() => void refetch()}>
        Try again
      </Button>
    </span>
  );
}
