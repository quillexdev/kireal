"use client";

import dynamic from "next/dynamic";
import { useState } from "react";
import { useConfig } from "@/components/site/providers";
import { AddressChip } from "@/components/ui/address";
import { Button } from "@/components/ui/button";
import { CopyButton, CopyTextButton } from "@/components/ui/copy";
import { DownloadIcon } from "@/components/ui/icons";
import { Facts } from "@/components/ui/section";
import { getSnapshot, type Report } from "@/lib/api";
import { errorText } from "@/lib/errors";
import { bytesText, countText, dayText, momentText, plural } from "@/lib/format";
import { checkOf } from "@/lib/report";
import { explorer, site } from "@/lib/site";
import { CheckTag } from "./check-tag";
import { RecomputePanel } from "./recompute";
import type { Recompute } from "./use-recompute";

/** Loads the code for wallets, and only when somebody wants to anchor. */
const Anchor = dynamic(() => import("@/components/wallet/anchor").then((module) => module.Anchor), {
  ssr: false,
  loading: () => <p className="text-15 text-muted">Loading</p>,
});

const LEVEL = { rust: "Rust", "rattle-safe": "Rattle", "rattle-proved": "Rattle" } as const;

function save(bytes: Uint8Array<ArrayBuffer>, name: string): void {
  const url = URL.createObjectURL(new Blob([bytes], { type: "text/plain" }));
  const link = Object.assign(document.createElement("a"), { href: url, download: name });
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

interface AboutProps {
  readonly report: Report;
  readonly recompute: Recompute;
  readonly onRecompute: () => void;
}

/** Where a report comes from, and everything that somebody needs to check it. */
export function About({ report, recompute, onRecompute }: AboutProps) {
  const config = useConfig();
  const [anchoring, setAnchoring] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const { hash, blockNumber, blockTime, sources, engines, anchors, anchorCount } = report;
  const block = explorer("block", blockNumber);
  const first = anchors.find((anchor) => anchor.first) ?? anchors[0];
  const isWorking = ["downloading", "running", "comparing"].includes(recompute.at);
  const download = () => {
    setProblem(null);
    getSnapshot(hash).then(
      (bytes) => save(bytes, `kireal-${hash.slice(2, 10)}.snapshot.txt`),
      (error) => setProblem(errorText(error)),
    );
  };
  return (
    <div className="flex flex-col gap-6">
      <Facts
        items={[
          [
            "Block",
            block ? (
              <a href={block} target="_blank" rel="noreferrer" className="link">
                {countText(Number(blockNumber))}
              </a>
            ) : (
              countText(Number(blockNumber))
            ),
          ],
          ["Time", momentText(blockTime)],
          ["Sources", sources === 2 ? "Read from two sources" : "Read from one source"],
          ["Engines", `TypeScript ${engines.a} and ${LEVEL[engines.level]} ${engines.b}, with the same result`],
          ["Chain check", <CheckTag key="check" {...checkOf(report)} />],
          ["Report hash", <AddressHash key="hash" value={hash} what="report hash" />],
          [
            "Snapshot hash",
            <span key="snapshot">
              <AddressHash value={report.snapshotHash} what="snapshot hash" />
              <span className="text-muted">{bytesText(report.snapshotBytes)}</span>
            </span>,
          ],
          first
            ? [
                "Anchors",
                <span key="anchors" className="inline-flex flex-wrap items-center gap-x-1.5">
                  First anchored {dayText(first.at)} by <AddressChip value={first.by} what="account" />
                  {anchorCount > 1 && <span className="text-muted">({plural(anchorCount, "anchor")})</span>}
                </span>,
              ]
            : null,
        ]}
      />
      <div className="flex flex-wrap items-start gap-3">
        <Button variant="primary" onClick={onRecompute} busy={isWorking}>
          Recompute
        </Button>
        {config?.locksOpen && !anchoring && <Button onClick={() => setAnchoring(true)}>Anchor on chain</Button>}
        <CopyTextButton text={`${site.url}/r/${hash}`}>Copy link</CopyTextButton>
        <Button onClick={download}>
          <DownloadIcon />
          Download snapshot
        </Button>
      </div>
      {problem && (
        <p role="alert" className="text-15 text-danger">
          {problem}
        </p>
      )}
      <RecomputePanel report={report} state={recompute} onRetry={onRecompute} />
      {anchoring && config && <Anchor report={report} config={config} />}
    </div>
  );
}

const AddressHash = ({ value, what }: { readonly value: string; readonly what: string }) => (
  <span className="flex items-center break-all font-mono text-13">
    <span>{value}</span>
    <CopyButton text={value} what={what} />
  </span>
);
