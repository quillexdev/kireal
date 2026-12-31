"use client";

import { locksAbi } from "@kireal/engine/abi";
import { type FormEvent, useState } from "react";
import { type Hex, parseEventLogs, type TransactionReceipt, zeroAddress } from "viem";
import { AddressChip } from "@/components/ui/address";
import { Amount } from "@/components/ui/amount";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Field } from "@/components/ui/field";
import { toast } from "@/components/ui/toast";
import { useAccountAddress, WalletGate, WalletScope } from "@/components/wallet/connect";
import { TransactionLink, TransactionProgress, useTransaction } from "@/components/wallet/transaction";
import type { LockDetail } from "@/lib/api";
import { amountText, shortHex } from "@/lib/format";
import { amountsAt, isNobody, isReleasing, type LockEvent, unitOf } from "@/lib/locks";
import { isAddress } from "@/lib/schedules";
import { site } from "@/lib/site";
import { isMistyped } from "./checksum";

interface LockActionsProps {
  readonly lock: LockDetail;
  readonly time: number;
  /** What a transaction has just changed. */
  readonly onEvents: (events: readonly LockEvent[]) => void;
  /** Something didn't work, so the lock may not be what it looks like here. */
  readonly onTrouble: () => void;
}

/** Everything that can be done with a lock: releasing it, and giving it to another address. */
export const LockActions = (props: LockActionsProps) => (
  <WalletScope>
    <Actions {...props} />
  </WalletScope>
);

const lower = (address: string) => address.toLowerCase() as Hex;

/** What a transaction did to a lock, in the words of the API. */
function eventsOf({ logs, transactionHash: tx }: TransactionReceipt, id: string, at: number): LockEvent[] {
  return parseEventLogs({ abi: locksAbi, logs }).flatMap((log): LockEvent[] => {
    if (lower(log.address) !== site.contracts.locks || log.args.lockId !== BigInt(id)) return [];
    switch (log.eventName) {
      case "LockReleased":
        return [{ kind: "released", account: lower(log.args.beneficiary), amount: String(log.args.amount), tx, at }];
      case "BeneficiaryTransferStarted":
        return [{ kind: "offered", account: lower(log.args.to), amount: null, tx, at }];
      case "BeneficiaryTransferred":
        return [{ kind: "transferred", account: lower(log.args.to), amount: null, tx, at }];
      default:
        return [];
    }
  });
}

type Action = "release" | "accept" | "offer";

function Actions({ lock, time, onEvents, onTrouble }: LockActionsProps) {
  const { id, beneficiary, pendingBeneficiary: offeredTo, transferable } = lock;
  const account = useAccountAddress();
  const { state, send, isBusy, reset } = useTransaction();
  const [latest, setLatest] = useState<Action | null>(null);
  const [isChoosing, setChoosing] = useState(false);
  const unit = unitOf(lock.token);
  const { total, released, ready } = amountsAt(lock, time);
  const left = total - released;

  const canRelease = isReleasing(lock, time);
  const isOffered = left > 0n && offeredTo !== null;
  const canAccept = isOffered && account === offeredTo;
  const canTransfer = left > 0n && transferable && account === beneficiary;
  const isUseful = canRelease || canAccept || canTransfer || (isOffered && !account);

  /** Says whether it worked. `words` are for a message in the end. */
  const run = async (
    action: Action,
    functionName: string,
    args: readonly unknown[],
    words: (events: readonly LockEvent[]) => string,
  ): Promise<boolean> => {
    setLatest(action);
    const receipt = await send({ address: site.contracts.locks, abi: locksAbi, functionName, args });
    if (!receipt) {
      onTrouble();
      return false;
    }
    const events = eventsOf(receipt, id, time);
    onEvents(events);
    toast(words(events), <TransactionLink hash={receipt.transactionHash} />);
    reset();
    return true;
  };
  const release = () =>
    run("release", "release", [BigInt(id)], (events) => {
      const sum = events.reduce((all, { amount }) => all + BigInt(amount ?? 0), 0n);
      return `Released ${amountText(sum, unit)}.`;
    });
  const accept = () => run("accept", "acceptBeneficiary", [BigInt(id)], () => `Accepted lock ${id}.`);
  const offer = (to: string) =>
    run("offer", "transferBeneficiary", [BigInt(id), to], () => `Offered lock ${id} to ${shortHex(to)}.`);
  const takeBack = () => run("offer", "transferBeneficiary", [BigInt(id), zeroAddress], () => "Took back the offer.");

  /** Only the button that was used shows that something is going on. */
  const wait = (action: Action) => ({
    busy: isBusy && latest === action,
    reason: isBusy && latest !== action ? "One transaction at a time." : null,
  });
  const nothing = released > 0n ? "Nothing has vested since the last release." : "Nothing has vested yet.";
  return (
    <>
      {/* A button names the token, and its symbol can be longer than a phone is wide. */}
      <div className={`flex flex-col items-start gap-6 wrap-anywhere empty:hidden ${canRelease ? "" : "mt-8"}`}>
        {isUseful && (
          <WalletGate
            prompt={
              isOffered && (
                <p className="measure text-15 text-muted">
                  This lock was offered to <AddressChip value={offeredTo} what="new address" copy={false} />. That
                  wallet can accept it here.
                </p>
              )
            }
          >
            {() => (
              <>
                {(canRelease || canTransfer) && (
                  <div>
                    <div className="flex flex-wrap items-start gap-3">
                      {canRelease && (
                        <Button
                          variant={canAccept ? "secondary" : "primary"}
                          {...wait("release")}
                          {...(ready === 0n && !isBusy && { reason: nothing })}
                          onClick={() => void release()}
                        >
                          Release {amountText(ready, unit)}
                        </Button>
                      )}
                      {/* The same button for both, so that it keeps the focus. */}
                      {canTransfer && (
                        <Button
                          {...wait("offer")}
                          onClick={() => {
                            if (isOffered) return void takeBack();
                            reset();
                            setChoosing(true);
                          }}
                        >
                          {isOffered ? "Take back the offer" : "Transfer to another address"}
                        </Button>
                      )}
                    </div>
                    {canTransfer && isOffered && (
                      <p className="measure mt-3 text-15 text-muted">
                        You offered this lock to <AddressChip value={offeredTo} what="new address" copy={false} />. It
                        stays yours until that address accepts.
                      </p>
                    )}
                  </div>
                )}
                {canAccept && (
                  <div className="border-line-strong border-l-2 py-1 pl-5">
                    <p className="measure">
                      This lock was offered to you. If you accept it, everything that isn't released yet goes to you:{" "}
                      <Amount value={left} unit={unit} />.
                    </p>
                    <div className="mt-4">
                      <Button variant="primary" {...wait("accept")} onClick={() => void accept()}>
                        Accept this lock
                      </Button>
                    </div>
                  </div>
                )}
              </>
            )}
          </WalletGate>
        )}
        {!isChoosing && <TransactionProgress state={state} />}
      </div>
      <Dialog
        open={isChoosing}
        title="Transfer to another address"
        onClose={() => {
          setChoosing(false);
          if (!isBusy) reset();
        }}
      >
        <NewBeneficiary
          lock={lock}
          isBusy={isBusy}
          onChoose={(to) => void offer(to).then((isOffered) => isOffered && setChoosing(false))}
        />
        <div className="mt-5 empty:hidden">
          <TransactionProgress state={state} />
        </div>
      </Dialog>
    </>
  );
}

/** Why a lock can't be offered to an address. Null if it can. */
function problemWith(address: string, { beneficiary, token }: LockDetail): string | null {
  if (!isAddress(address)) return "Enter the whole address. It starts with 0x and has 42 characters.";
  if (isMistyped(address)) return "This address has a typo. Copy it again.";
  const to = lower(address.trim());
  if (to === beneficiary) return "This lock already belongs to this address.";
  if (isNobody(to) || to === site.contracts.locks || to === token.address) {
    return "Nobody could ever accept a lock at this address.";
  }
  return null;
}

interface NewBeneficiaryProps {
  readonly lock: LockDetail;
  readonly isBusy: boolean;
  readonly onChoose: (address: string) => void;
}

function NewBeneficiary({ lock, isBusy, onChoose }: NewBeneficiaryProps) {
  const [address, setAddress] = useState("");
  const [error, setError] = useState<string | null>(null);
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const problem = problemWith(address, lock);
    setError(problem);
    if (problem) event.currentTarget.querySelector("input")?.focus();
    else onChoose(lower(address.trim()));
  };
  return (
    <form onSubmit={submit} className="flex flex-col items-start gap-5">
      <p>Nothing changes until the new address accepts. Until then you can take the offer back.</p>
      <Field
        label="New address"
        mono
        placeholder="0x…"
        value={address}
        onChange={(event) => {
          setAddress(event.target.value);
          setError(null);
        }}
        readOnly={isBusy}
        error={error}
        className="w-full"
      />
      <p className="text-15 text-muted">
        Whatever isn't released by then goes to the new address. Release first what you want to keep.
      </p>
      <Button type="submit" variant="primary" busy={isBusy}>
        Offer this lock
      </Button>
    </form>
  );
}
