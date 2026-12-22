"use client";

import { reportsAbi } from "@kireal/engine/abi";
import { useQueryClient } from "@tanstack/react-query";
import { useReadContract } from "wagmi";
import { Button } from "@/components/ui/button";
import { toast } from "@/components/ui/toast";
import type { Report } from "@/lib/api";
import { site } from "@/lib/site";
import { WalletGate, WalletScope } from "./connect";
import { TransactionLink, TransactionProgress, useTransaction } from "./transaction";

function AnchorWith({ report, account }: { readonly report: Report; readonly account: `0x${string}` }) {
  const client = useQueryClient();
  const { state, send, isBusy } = useTransaction();
  const { data: hasAnchored } = useReadContract({
    address: site.contracts.reports,
    abi: reportsAbi,
    functionName: "hasAnchored",
    args: [report.hash, account],
  });
  const isDone = state.at === "confirmed";
  const anchor = async () => {
    const receipt = await send({
      address: site.contracts.reports,
      abi: reportsAbi,
      functionName: "anchor",
      args: [report.hash, report.token.address, BigInt(report.blockNumber)],
    });
    if (!receipt) return;
    toast("Anchored on chain.", <TransactionLink hash={receipt.transactionHash} />);
    // The page shows it as soon as the index has it.
    setTimeout(() => void client.invalidateQueries({ queryKey: ["report", report.hash] }), 4_000);
  };
  return (
    <div className="flex flex-col items-start gap-4">
      {!isDone && (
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
