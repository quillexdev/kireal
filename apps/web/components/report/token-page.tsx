"use client";

import Link from "next/link";
import { useState } from "react";
import { useConfig } from "@/components/site/providers";
import { AddressChip } from "@/components/ui/address";
import { later } from "@/components/ui/later";
import { ErrorState, Skeleton } from "@/components/ui/states";
import { type StepLine, StepProgress } from "@/components/ui/steps";
import { type Asset, getJson, paths, type Token } from "@/lib/api";
import { ApiError } from "@/lib/errors";
import type { Stage } from "@/lib/follow";
import { countText } from "@/lib/format";
import { useQuery } from "@/lib/query";
import { ReportSheet } from "./report-sheet";
import { useFreshReport } from "./use-fresh-report";

/** It stands far below the answer and needs more of the token's data, so the page works without it at first. */
const TokenNow = later(() => import("./token-now").then((module) => module.TokenNow), <div className="min-h-48" />);

const STAGES = ["queued", "reading", "computing", "checking"] as const;

function stepsOf({ at, block }: Stage): StepLine[] {
  const now = STAGES.indexOf(at);
  const texts = [
    "Waiting for its turn",
    block ? `Reading pools at block ${countText(Number(block))}` : "Reading pools",
    "Computing",
    "Checking with Uniswap",
  ];
  const steps = texts.map(
    (text, i): StepLine => ({ text, state: i < now ? "done" : i === now ? "running" : "waiting" }),
  );
  // Hardly anybody ever has to wait.
  return at === "queued" ? steps : steps.slice(1);
}

/** A token's newest report. An older one stays in view while the browser asks for a new one. */
export function TokenPage({ address, initial }: { readonly address: string; readonly initial: Token | null }) {
  const config = useConfig();
  const { data: token } = useQuery({
    queryKey: ["token", address],
    queryFn: ({ signal }) => getJson<Token>(paths.token(address), { signal }),
    ...(initial && { initialData: initial, initialDataUpdatedAt: 0 }),
  });
  const quotes = token?.quotes ?? [];
  const [chosen, setChosen] = useState<Asset | null>(null);
  const quote = chosen ?? quotes[0] ?? "ETH";
  const info = token?.token;

  return (
    <div className="pt-8 sm:pt-12">
      <div className="sheet flex flex-wrap items-end justify-between gap-x-10 gap-y-4">
        <div className="min-w-0">
          <h1 className="flex flex-wrap items-baseline gap-x-3 text-22">
            {info ? (
              <>
                <bdi>{info.symbol ?? "Token without a symbol"}</bdi>
                {info.name && <bdi className="font-normal text-muted">{info.name}</bdi>}
              </>
            ) : (
              <span className="text-muted">Token</span>
            )}
          </h1>
          <p className="text-15 text-muted">
            <AddressChip value={address} what="token address" place="token" />
          </p>
        </div>
        {quotes.length > 1 && <QuoteTabs quotes={quotes} chosen={quote} onChoose={setChosen} />}
      </div>
      <div className="mt-8 sm:mt-10">
        {config && !hasUniswap(config.uniswap) ? (
          <p className="sheet measure pb-16 text-22">
            Uniswap isn't on this network yet, so there are no pools to read.
          </p>
        ) : (
          // Each asset has its own request and its own report.
          <Newest key={quote} address={address} quote={quote} token={token ?? null} />
        )}
      </div>
    </div>
  );
}

const hasUniswap = (contracts: Readonly<Record<string, string | null>>) =>
  Boolean(contracts.v3Factory ?? contracts.poolManager);

function QuoteTabs({
  quotes,
  chosen,
  onChoose,
}: {
  readonly quotes: readonly Asset[];
  readonly chosen: Asset;
  readonly onChoose: (quote: Asset) => void;
}) {
  return (
    <fieldset className="flex border border-line-strong">
      <legend className="sr-only">Sold for</legend>
      {quotes.map((quote) => (
        <label
          key={quote}
          className="flex min-h-11 min-w-20 cursor-pointer items-center justify-center px-4 text-15 hover:bg-surface has-checked:bg-ink has-checked:text-bg has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-streak"
        >
          <input
            type="radio"
            name="quote"
            className="sr-only"
            checked={quote === chosen}
            onChange={() => onChoose(quote)}
          />
          {quote}
        </label>
      ))}
    </fieldset>
  );
}

function Newest({
  address,
  quote,
  token,
}: {
  readonly address: string;
  readonly quote: Asset;
  readonly token: Token | null;
}) {
  const { report: fresh, error, stage, again } = useFreshReport(address, quote);
  const report = fresh ?? token?.reports[quote] ?? null;
  const problem = error && (
    <ErrorState error={error} onRetry={again}>
      {error instanceof ApiError && error.v2Pair && (
        <>
          It has a Uniswap v2 pair, <AddressChip value={error.v2Pair} what="v2 pair" />. Reports cover v3 and v4 pools
          only.
        </>
      )}
    </ErrorState>
  );

  if (!report) {
    return (
      <div className={problem ? "sheet pb-24" : "sheet min-h-dvh"}>
        {problem || (
          <>
            <div className="max-w-[60rem] space-y-3">
              <Skeleton className="h-9 w-full sm:h-12" />
              <Skeleton className="h-9 w-4/5 sm:h-12" />
              <Skeleton className="mt-6 h-7 w-1/2" />
            </div>
            <div className="mt-10">{stage && <StepProgress steps={stepsOf(stage)} label="Making a report" />}</div>
            {stage?.isLate && (
              <p className="measure mt-6 text-15 text-muted">
                This takes longer than usual.{" "}
                <Link href="/status" className="link">
                  See whether everything works
                </Link>
              </p>
            )}
          </>
        )}
      </div>
    );
  }
  return (
    <ReportSheet
      report={report}
      isUpdating={stage !== null && !fresh}
      notice={problem && <div className="mt-6">{problem}</div>}
    >
      {token && <TokenNow token={token} report={report} />}
    </ReportSheet>
  );
}
