"use client";

import { PageLink } from "@/components/site/page-link";
import { CheckIcon, CrossIcon } from "@/components/ui/icons";
import { ErrorState } from "@/components/ui/states";
import { type StepLine, StepProgress } from "@/components/ui/steps";
import type { Report } from "@/lib/api";
import { bytesText, plural } from "@/lib/format";
import { site } from "@/lib/site";
import type { Recompute } from "./use-recompute";

const ORDER = ["downloading", "running", "comparing"] as const;

/** What this browser is doing to check a report, and what came out of it. */
export function RecomputePanel({
  report,
  state,
  onRetry,
}: {
  readonly report: Report;
  readonly state: Recompute;
  readonly onRetry: () => void;
}) {
  if (state.at === "idle") return null;
  if (state.at === "failed") return <ErrorState error={state.error} onRetry={onRetry} />;
  if (state.at === "match" || state.at === "differs") return <Outcome report={report} state={state} />;
  const now = ORDER.indexOf(state.at);
  const texts = [
    `Downloading the snapshot (${bytesText(report.snapshotBytes)})`,
    `Running ${plural(report.pools.length + report.hookedPools.length, "pool")} at ${report.sizes.length} sizes`,
    "Comparing hashes",
  ];
  const steps = texts.map(
    (text, i): StepLine => ({ text, state: i < now ? "done" : i === now ? "running" : "waiting" }),
  );
  return <StepProgress steps={steps} label="Computing the report again" />;
}

function Outcome({
  report,
  state,
}: {
  readonly report: Report;
  readonly state: Extract<Recompute, { at: "match" | "differs" }>;
}) {
  const isMatch = state.at === "match";
  return (
    <div role="status" className={`border-l-2 py-1 pl-5 ${isMatch ? "border-ok" : "border-danger"}`}>
      <p className={`flex items-center gap-2 font-medium text-22 ${isMatch ? "text-ok" : "text-danger"}`}>
        {isMatch ? <CheckIcon /> : <CrossIcon />}
        {isMatch ? "Match" : "No match"}
      </p>
      <p className="measure mt-1">
        {isMatch
          ? "Your browser computed the same report, byte for byte."
          : "Your browser got a different result. Don't rely on this report, and tell us about it."}
      </p>
      <HashCompare published={report.hash} computed={state.computed} />
      <p className="mt-3 text-15">
        {isMatch ? (
          <PageLink href={`/verify?report=${report.hash}`} className="link inline-flex min-h-11 items-center">
            Check the inputs too
          </PageLink>
        ) : (
          <a
            href={`${site.repoUrl}/issues/new?title=${encodeURIComponent(`Report ${report.hash} doesn't match`)}`}
            target="_blank"
            rel="noreferrer"
            className="link inline-flex min-h-11 items-center"
          >
            Open an issue
          </a>
        )}
      </p>
    </div>
  );
}

/** Two hashes below each other, so that every digit can be compared. */
export function HashCompare({ published, computed }: { readonly published: string; readonly computed: string | null }) {
  const line = "break-all font-mono text-13";
  return (
    <dl className="mt-4 grid gap-x-6 gap-y-1 text-15 sm:grid-cols-[8rem_minmax(0,1fr)]">
      <dt className="text-muted">Published</dt>
      <dd className={line}>{published}</dd>
      <dt className="text-muted">Computed here</dt>
      <dd className={line}>{computed ?? "The snapshot can't be read"}</dd>
    </dl>
  );
}
