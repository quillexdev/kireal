"use client";

import { reportsAbi } from "@kireal/engine/abi";
import { useState } from "react";
import type { Hex } from "viem";
import { useReadContract } from "wagmi";
import { useReport } from "@/components/report/use-report";
import { Button } from "@/components/ui/button";
import { toast } from "@/components/ui/toast";
import type { Report } from "@/lib/api";
import { hasAnchor } from "@/lib/report";
import { site } from "@/lib/site";
import { WalletGate, WalletScope } from "./connect";
import { TransactionLink, TransactionProgress, useTransaction } from "./transaction";

const ASK_EVERY = 2_500;
/** The index needs a few seconds. If it's still behind after this time, more questions don't help. */
const ASK_FOR = 5 * 60_000;

/** An anchor that this page has just made. */
interface Made {
  readonly tx: Hex;
  /** How many anchors the page knew before it. */
  readonly before: number;
  readonly askUntil: number;
}

function AnchorWith({ report, account }: { readonly report: Report; readonly account: `0x${string}` }) {
  const { state, send, isBusy } = useTransaction();
  const { data: hasAnchored } = useReadContract({
    address: site.contracts.reports,
    abi: reportsAbi,
    functionName: "hasAnchored",
    args: [report.hash, account],
  });
  const [made, setMade] = useState<Made | null>(null);
  const isMissing = (data: Report) => made !== null && !hasAnchor(data, made.tx, made.before);
  const canAsk = made !== null && Date.now() < made.askUntil;
  const { data: known = report, isFetching } = useReport(report.hash, {
    initialData: report,
    // However long an answer takes on a poor connection, the next question waits for it.
    refetchInterval: ({ state: { data = report } }) => (canAsk && isMissing(data) ? ASK_EVERY : false),
  });
  const anchor = async () => {
    const before = known.anchorCount;
    const receipt = await send({
      address: site.contracts.reports,
      abi: reportsAbi,
      functionName: "anchor",
      args: [report.hash, report.token.address, BigInt(report.blockNumber)],
    });
    if (!receipt) return;
    toast("Anchored on chain.", <TransactionLink hash={receipt.transactionHash} />);
    setMade({ tx: receipt.transactionHash, before, askUntil: Date.now() + ASK_FOR });
  };
  return (
    <div className="flex flex-col items-start gap-4">
      {state.at !== "confirmed" && (
        <Button
          variant="primary"
          onClick={() => void anchor()}
          busy={isBusy}
          reason={hasAnchored ? "You've already anchored this report." : null}
        >
          Anchor on chain
        </Button>
      )}
      <TransactionProgress state={state} />
      {!canAsk && !isFetching && isMissing(known) && (
        <p className="measure text-15 text-muted">
          Your anchor is on chain, but Kireal hasn't read it yet.{" "}
          {/* This may be that page already, and only a new load of it asks again. */}
          <a href={`/r/${report.hash}`} className="link">
            This report's own page
          </a>{" "}
          will show it later.
        </p>
      )}
    </div>
  );
}

/** Writes the hash of a report into Kireal's contract, together with the time and the sender. */
export function Anchor({ report }: { readonly report: Report }) {
  const note = (
    <p className="measure text-15 text-muted">
      This writes the report's hash into a contract, with the time and your address. Nobody can change it afterwards.
    </p>
  );
  return (
    <WalletScope>
      <div className="flex flex-col gap-4 border-line-strong border-l-2 py-1 pl-5">
        {note}
        <WalletGate>{(account) => <AnchorWith report={report} account={account} />}</WalletGate>
      </div>
    </WalletScope>
  );
}
