"use client";

import { locksAbi } from "@kireal/engine/abi";
import { useLayoutEffect, useRef, useState } from "react";
import { type Address, type PublicClient, parseAbi, parseEventLogs, type TransactionReceipt } from "viem";
import { useConfig, useConnection, usePublicClient } from "wagmi";
import { getConnection } from "wagmi/actions";
import { Amount } from "@/components/ui/amount";
import { Button } from "@/components/ui/button";
import { toast } from "@/components/ui/toast";
import { useAccountAddress, WalletGate, WalletScope } from "@/components/wallet/connect";
import { type Call, TransactionProgress, useTransaction } from "@/components/wallet/transaction";
import { ApiError, errorText } from "@/lib/errors";
import { amountText, formatExact, plural, symbolOf, type Unit } from "@/lib/format";
import { unlike } from "@/lib/locks";
import { useQuery } from "@/lib/query";
import { isSchedule } from "@/lib/schedules";
import { site } from "@/lib/site";
import { isMistyped } from "./checksum";
import type { CreatedLock } from "./created-locks";
import { batchesOf, checkLine, type ReadyLine } from "./lines";
import { arePaused, PAUSED } from "./pause";

export interface LockToken extends Unit {
  readonly address: Address;
}

const LOCKS = site.contracts.locks;
// `approve` has no answer here, because some tokens, such as USDT on Ethereum, don't give one.
const tokenAbi = parseAbi([
  "function approve(address spender, uint256 amount)",
  "function allowance(address owner, address spender) view returns (uint256)",
  "function balanceOf(address owner) view returns (uint256)",
  "function decimals() view returns (uint8)",
]);

/** What a wallet has of a token, and how much of it the lock contract may take. */
async function readHoldings(client: PublicClient, address: Address, owner: Address) {
  const token = { address, abi: tokenAbi } as const;
  const [balance, allowance, decimals] = await Promise.all([
    client.readContract({ ...token, functionName: "balanceOf", args: [owner] }),
    client.readContract({ ...token, functionName: "allowance", args: [owner, LOCKS] }),
    client.readContract({ ...token, functionName: "decimals" }),
  ]);
  return { balance, allowance, decimals };
}

function useHoldings(token: LockToken | null) {
  const client = usePublicClient({ chainId: site.chainId });
  const account = useAccountAddress();
  return useQuery({
    queryKey: ["holdings", token?.address ?? null, account],
    queryFn: async () => (client && token && account ? readHoldings(client, token.address, account) : null),
    enabled: Boolean(client && token && account),
    refetchInterval: 15_000,
  });
}

/** How much of a token the connected wallet has. */
export const WalletBalance = ({ token }: { readonly token: LockToken }) => (
  <WalletScope>
    <Balance token={token} />
  </WalletScope>
);

function Balance({ token }: { readonly token: LockToken }) {
  const { data } = useHoldings(token);
  return (
    data && (
      <p className="text-15 text-muted">
        In your wallet: <Amount value={data.balance} unit={token} className="text-ink" />
      </p>
    )
  );
}

/** The IDs of the locks that a transaction made, in the order of their schedules. */
const idsOf = ({ logs }: TransactionReceipt) =>
  parseEventLogs({ abi: locksAbi, eventName: "LockCreated", logs })
    .filter(({ address }) => address.toLowerCase() === LOCKS)
    .map(({ args }) => String(args.lockId));
const sumOf = (lines: readonly ReadyLine[]) => lines.reduce((sum, { schedule }) => sum + schedule.amount, 0n);
const lastOf = (lines: readonly ReadyLine[]) => lines.at(-1)?.line ?? 0;

/** Why it can't go on, in words. */
class Stop extends Error {}
/** New locks were paused in the meantime. The button says so from now on. */
class Paused extends Error {}
/** What every step needs, as it was at the click. */
interface Parts {
  readonly client: PublicClient;
  readonly token: LockToken;
  readonly account: Address;
}

interface CreateLocksProps {
  readonly token: LockToken | null;
  readonly lines: readonly ReadyLine[];
  /** Lines that still need a change. */
  readonly unready: number;
  /** Locks in one transaction. */
  readonly batchSize: number;
  /** Whether new locks are paused, so that nothing can be sent. */
  readonly isPaused: boolean;
  /** What somebody has to do before anything can be sent. */
  readonly missing: string | null;
  readonly onBusy: (isBusy: boolean) => void;
  /** The wallet is asked to create the next locks. */
  readonly onAsk: () => void;
  /** The wallet has sent every line up to this one. Null if these lines didn't become locks after all. */
  readonly onSettled: (line: number | null) => void;
  /** These locks exist now. They're all the lines up to this one. */
  readonly onCreated: (locks: readonly CreatedLock[], line: number) => void;
}

/** The two steps that need a wallet: letting the contract take the tokens, and creating the locks. */
export const CreateLocks = (props: CreateLocksProps) => (
  <WalletScope>
    <Steps {...props} />
  </WalletScope>
);

function Steps(props: CreateLocksProps) {
  const { token, lines, unready, batchSize, isPaused, missing, onBusy, onAsk, onSettled, onCreated } = props;
  const config = useConfig();
  const client = usePublicClient({ chainId: site.chainId });
  const account = useAccountAddress();
  const { chainId } = useConnection();
  const { data: holdings, isError, setData } = useHoldings(token);
  const { state, send, reset } = useTransaction();
  const [isRunning, setRunning] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  // Two quick clicks come before the page is drawn again.
  const isTaken = useRef(false);
  const isGone = useRef(false);
  // The URL belongs to the next page from the same moment on, so this can't wait until that page is drawn.
  useLayoutEffect(() => {
    isGone.current = false;
    return () => {
      isGone.current = true;
    };
  }, []);
  const total = sumOf(lines);
  const count = lines.length + unready;

  /** Runs one step at a time, and nothing on the page can be changed until it's over. */
  const run = (step: (parts: Parts) => Promise<void>) => async () => {
    if (isTaken.current || !client || !token || !account) return;
    isTaken.current = true;
    setRunning(true);
    onBusy(true);
    setProblem(null);
    reset();
    try {
      await step({ client, token, account });
    } catch (error) {
      reset();
      if (error instanceof Paused) return;
      setProblem(troubleOf(error));
    } finally {
      isTaken.current = false;
      setRunning(false);
      setNote(null);
      onBusy(false);
    }
  };

  /** Looks at everything again before the wallet asks, because a lot of time may have passed. Gives the allowance. */
  const check = async ({ client, token, account }: Parts, lines: readonly ReadyLine[]): Promise<bigint> => {
    if (getConnection(config).address?.toLowerCase() !== account) {
      throw new Stop("Your wallet switched to another account. Choose the one with the tokens, then go on.");
    }
    const [{ timestamp }, holdings, isPausedNow] = await Promise.all([
      client.getBlock(),
      readHoldings(client, token.address, account),
      arePaused(),
    ]);
    setData(() => holdings);
    if (isPausedNow) throw new Paused();
    const { balance, allowance, decimals } = holdings;
    if (decimals !== token.decimals) {
      throw new Stop("This token now counts with other decimals, so the amounts could be wrong. Reload the page.");
    }
    const rules = { decimals, now: Number(timestamp), token: token.address, contract: LOCKS, isMistyped };
    for (const { line, row } of lines) {
      const checked = checkLine(row, rules);
      if (!isSchedule(checked)) throw new Stop(`Line ${line}: ${checked}`);
    }
    if (balance < sumOf(lines)) throw new Stop(tooFew(balance, sumOf(lines), token));
    return allowance;
  };

  /** Looks again after an approval until it shows. A node can be a block behind the one that had the transaction. */
  const settled = async (parts: Parts, isNew: (allowance: bigint) => boolean): Promise<bigint> => {
    let allowance = await check(parts, lines);
    for (let tries = 1; tries < 10 && !isNew(allowance); tries++) {
      await new Promise((resolve) => setTimeout(resolve, 1_000));
      allowance = await check(parts, lines);
    }
    return allowance;
  };

  const approve = run(async (parts) => {
    const { client, token, account } = parts;
    const allowance = await check(parts, lines);
    if (allowance >= total) return;
    const call = (amount: bigint): Call => ({
      address: token.address,
      abi: tokenAbi,
      functionName: "approve",
      args: [LOCKS, amount],
    });
    const isPossible = await client.simulateContract({ ...call(total), account }).then(
      () => true,
      () => false,
    );
    // Nobody is there any more to agree to it.
    if (isGone.current) return;
    // Some tokens, such as USDT on Ethereum, only change an approval that is zero.
    if (allowance > 0n && !isPossible) {
      setNote("This token takes a new approval only after the old one is back at zero, so your wallet asks twice.");
      if (!(await send(call(0n)))) return;
      await settled(parts, (left) => left === 0n);
      if (isGone.current) return;
    }
    if (!(await send(call(total)))) return;
    const now = await settled(parts, (allowed) => allowed >= total);
    if (now < total) {
      const [allowed, needed] = unlike(now, total, token.decimals);
      const symbol = symbolOf(token);
      throw new Stop(`The lock contract may take ${allowed} ${symbol}, but needs ${needed} ${symbol}.`);
    }
    toast(`Approved ${amountText(total, token)}.`);
    // Its last step says "Confirmed", and that would stand below the button that creates the locks.
    reset();
  });

  const create = run(async (parts) => {
    const { token } = parts;
    const batches = batchesOf(lines, batchSize);
    for (const [index, batch] of batches.entries()) {
      if (batches.length > 1) setNote(`Transaction ${index + 1} of ${batches.length}`);
      const left = batches.slice(index).flat();
      const allowance = await check(parts, left);
      // Nobody is there any more to agree to it, and the URL belongs to another page.
      if (isGone.current) return;
      if (allowance < sumOf(left)) throw new Stop(`Approve ${amountText(sumOf(left), token)} first.`);
      const schedules = batch.map(({ schedule: { who, amount, start, cliff, end, transferable } }) => ({
        beneficiary: who,
        amount,
        start: BigInt(start),
        cliff: BigInt(cliff),
        duration: BigInt(end - start),
        transferable,
      }));
      onAsk();
      const receipt = await send(
        { address: LOCKS, abi: locksAbi, functionName: "create", args: [token.address, schedules] },
        { lines: batch.map(({ line }) => line), onSent: () => isGone.current || onSettled(lastOf(batch)) },
      );
      const ids = receipt ? idsOf(receipt) : [];
      if (isGone.current) {
        if (ids.length > 0) toast(`Created ${plural(ids.length, "lock")}.`);
        return;
      }
      if (ids.length !== batch.length) {
        onSettled(null);
        if (!receipt) return;
        throw new Stop("The transaction didn't create these locks. Look at it in your wallet before you try again.");
      }
      onCreated(
        batch.map(({ schedule }, i) => ({ id: ids[i] as string, unit: token, schedule })),
        lastOf(batch),
      );
    }
    toast(`Created ${plural(lines.length, "lock")}.`);
  });

  const needsApproval = Boolean(holdings && holdings.allowance < total);
  const reason =
    (isPaused ? PAUSED : missing) ??
    (isError
      ? "Your wallet's balance can't be read right now. The network is slow to answer."
      : !holdings || !token
        ? "Reading your wallet."
        : holdings.balance < total
          ? tooFew(holdings.balance, total, token)
          : null);
  const isReady = isRunning || !reason;
  const nextStep = (
    <>
      {isReady && token && (
        <p className="measure">
          {needsApproval ? (
            <>
              First you let the lock contract take exactly {formatExact(total, token.decimals)}{" "}
              <bdi>{symbolOf(token)}</bdi>, and nothing moves yet. Then you create the locks.
            </>
          ) : (
            <>
              The lock contract may take <Amount value={total} unit={token} /> now. The tokens move when you create the
              locks, and then only the schedules can free them.
            </>
          )}
        </p>
      )}
      <Button
        variant="primary"
        busy={isRunning}
        reason={isReady ? null : reason}
        onClick={() => void (needsApproval ? approve() : create())}
      >
        {isReady && token && needsApproval
          ? `Approve ${amountText(total, token)}`
          : `Create ${count > 0 ? plural(count, "lock") : "locks"}`}
      </Button>
    </>
  );
  return (
    // Labels, reasons and mistakes name the token, and its symbol can be longer than a phone is wide.
    <div className="flex flex-col items-start gap-5 wrap-anywhere">
      {isPaused && !(account && chainId === site.chainId) ? (
        // Nobody should connect a wallet or switch its network for something that can't be sent anyway.
        nextStep
      ) : (
        <WalletGate prompt={<p>Connect the wallet that has the tokens.</p>}>{() => nextStep}</WalletGate>
      )}
      {note && <p className="measure text-15 text-muted">{note}</p>}
      <TransactionProgress state={state} />
      {problem && (
        <p role="alert" className="measure text-15 text-danger">
          {problem}
        </p>
      )}
    </div>
  );
}

/** What somebody reads when a step can't go on. */
function troubleOf(error: unknown): string {
  if (error instanceof Stop) return error.message;
  // The API only answers so many questions a minute, and it says how long to wait.
  if (error instanceof ApiError && error.code === "RATE_LIMITED") return errorText(error);
  return "The network is slow to answer. Try again in a moment.";
}

function tooFew(balance: bigint, total: bigint, token: LockToken): string {
  const [owned, needed] = unlike(balance, total, token.decimals);
  const symbol = symbolOf(token);
  return `This wallet has ${owned} ${symbol}, and these locks need ${needed} ${symbol}.`;
}
