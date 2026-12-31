"use client";

import { useState } from "react";
import type { Abi, Address, Hex, PublicClient, TransactionReceipt } from "viem";
import { useConfig } from "wagmi";
import { getConnection, getPublicClient, writeContract } from "wagmi/actions";
import { OutsideIcon } from "@/components/ui/icons";
import { type StepLine, StepProgress } from "@/components/ui/steps";
import { formatAmount } from "@/lib/format";
import { explorer } from "@/lib/site";
import { chain } from "@/lib/wagmi";
import { gasError, walletErrorText } from "@/lib/wallet-errors";

export interface Call {
  readonly address: Address;
  readonly abi: Abi;
  readonly functionName: string;
  readonly args: readonly unknown[];
}
export type TransactionState =
  | { readonly at: "idle" | "simulating" | "confirming" }
  | { readonly at: "sending" | "confirmed"; readonly hash: Hex }
  | { readonly at: "failed"; readonly text: string; readonly hash: Hex | null };

interface SendOptions {
  /** The numbers of the schedules in it, as people see them. */
  readonly lines?: readonly number[];
  /** The wallet has sent it, so it can happen from now on, even if this page is closed. */
  readonly onSent?: () => void;
}

/** A refusal that already has its words. */
class Refused extends Error {}

const POLL_MS = 1_000;
/**
 * Waits until a block has a transaction that the wallet has sent. Trouble with the node says nothing about the
 * transaction, so it only means asking again. Somebody who reads that it failed would send it a second time.
 */
async function receiptOf(client: PublicClient, sent: Hex, onHash: (hash: Hex) => void): Promise<TransactionReceipt> {
  let hash = sent;
  let isCancelled = false;
  for (;;) {
    const receipt = await client
      .waitForTransactionReceipt({
        hash,
        timeout: 0,
        pollingInterval: POLL_MS,
        // Speeding a transaction up in the wallet gives it a new hash. Cancelling it puts another one in its place.
        onReplaced: ({ reason, transaction }) => {
          hash = transaction.hash;
          isCancelled = reason !== "repriced";
          onHash(hash);
        },
      })
      .catch(() => null);
    if (isCancelled) throw new Refused("The transaction was cancelled in the wallet. Nothing changed.");
    if (receipt?.status === "reverted") throw new Refused("The transaction failed. Nothing changed.");
    if (receipt) return receipt;
    await new Promise((resolve) => setTimeout(resolve, 2 * POLL_MS));
  }
}

/** Sends one transaction at a time. Every one is simulated first, so a wallet never asks about one that would fail. */
export function useTransaction() {
  const config = useConfig();
  const [state, setState] = useState<TransactionState>({ at: "idle" });

  /** Gives the receipt, or null if it didn't work. The state says why. */
  const send = async (call: Call, { lines, onSent }: SendOptions = {}): Promise<TransactionReceipt | null> => {
    let hash: Hex | null = null;
    try {
      setState({ at: "simulating" });
      const { address: account } = getConnection(config);
      const client = getPublicClient(config, { chainId: chain.id });
      if (!account || !client) throw new Refused("Connect a wallet to continue.");
      const { request } = await client.simulateContract({ ...call, account });
      const [gas, price, balance] = await Promise.all([
        client.estimateContractGas({ ...call, account }),
        client.getGasPrice(),
        client.getBalance({ address: account }),
      ]);
      const cost = (gas * price * 12n) / 10n;
      if (balance < cost) throw new Refused(gasError(formatAmount(cost, 18)));
      setState({ at: "confirming" });
      hash = await writeContract(config, { ...request, chainId: chain.id } as Parameters<typeof writeContract>[1]);
      setState({ at: "sending", hash });
      onSent?.();
      const receipt = await receiptOf(client, hash, (next) => {
        hash = next;
        setState({ at: "sending", hash });
      });
      setState({ at: "confirmed", hash: receipt.transactionHash });
      return receipt;
    } catch (error) {
      setState({
        at: "failed",
        text: error instanceof Refused ? error.message : walletErrorText(error, lines),
        hash,
      });
      return null;
    }
  };
  const isBusy = state.at === "simulating" || state.at === "confirming" || state.at === "sending";
  return { state, send, isBusy, reset: () => setState({ at: "idle" }) };
}

export function TransactionLink({ hash }: { readonly hash: Hex }) {
  const href = explorer("tx", hash);
  if (!href) return null;
  return (
    <a
      href={href}
      target="_blank"
      rel="noreferrer"
      className="link -my-3 inline-flex min-h-11 items-center gap-1 self-start"
    >
      See the transaction
      <OutsideIcon className="size-4" />
    </a>
  );
}

const ORDER = ["simulating", "confirming", "sending"] as const;
const WORDS = { simulating: "Checking the transaction", confirming: "Confirm in your wallet", sending: "Sending" };

/** Where a transaction is, from the check before it to the block that has it. */
export function TransactionProgress({ state }: { readonly state: TransactionState }) {
  if (state.at === "idle") return null;
  if (state.at === "failed") {
    return (
      <p role="alert" className="measure text-15 text-danger">
        {state.text} {state.hash && <TransactionLink hash={state.hash} />}
      </p>
    );
  }
  const now = state.at === "confirmed" ? ORDER.length : ORDER.indexOf(state.at);
  const steps = ORDER.map(
    (at, i): StepLine => ({ text: WORDS[at], state: i < now ? "done" : i === now ? "running" : "waiting" }),
  );
  if (state.at === "confirmed") steps.push({ text: "Confirmed", state: "done" });
  return (
    <div className="flex flex-col gap-3 text-15">
      <StepProgress steps={steps} label="Your transaction" />
      {"hash" in state && <TransactionLink hash={state.hash} />}
    </div>
  );
}
