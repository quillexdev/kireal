import type { Address } from "@kireal/engine";
import { locksAbi } from "@kireal/engine/abi";
import { type PublicClient, parseEventLogs, type TransactionReceipt } from "viem";
import { write } from "./calls.ts";
import type { Wallet } from "./wallets.ts";

export interface Schedule {
  readonly beneficiary: Address;
  readonly amount: bigint;
  readonly start: bigint;
  readonly cliff: bigint;
  readonly duration: bigint;
  readonly transferable: boolean;
}
type EventName = "LockCreated" | "LockReleased" | "BeneficiaryTransferStarted" | "BeneficiaryTransferred";

/** The events of one kind that KirealLocks emitted in a transaction. */
export function lockEventsIn<const N extends EventName>(receipt: TransactionReceipt, locks: Address, eventName: N) {
  return parseEventLogs({ abi: locksAbi, eventName, logs: receipt.logs, strict: true }).filter(
    (log) => log.address.toLowerCase() === locks,
  );
}

/** Creates locks for tokens that are already approved, and returns their IDs. */
export async function createLocks(
  client: PublicClient,
  wallet: Wallet,
  locks: Address,
  token: Address,
  schedules: readonly Schedule[],
): Promise<{ ids: bigint[]; receipt: TransactionReceipt }> {
  const args = [token, schedules] as const;
  const receipt = await write(client, wallet, { address: locks, abi: locksAbi, functionName: "create", args });
  return { ids: lockEventsIn(receipt, locks, "LockCreated").map((log) => log.args.lockId), receipt };
}

/** Releases one lock and returns what the contract paid, to whom, and when. */
export async function releaseLock(
  client: PublicClient,
  wallet: Wallet,
  locks: Address,
  id: bigint,
  gas?: bigint,
): Promise<{ amount: bigint; beneficiary: Address; at: bigint; receipt: TransactionReceipt }> {
  const receipt = await write(client, wallet, {
    address: locks,
    abi: locksAbi,
    functionName: "release",
    args: [id],
    ...(gas === undefined ? {} : { gas }),
  });
  const [event] = lockEventsIn(receipt, locks, "LockReleased");
  if (!event) throw new Error(`Releasing lock ${id} emitted no event`);
  const { timestamp } = await client.getBlock({ blockNumber: receipt.blockNumber });
  return {
    amount: event.args.amount,
    beneficiary: event.args.beneficiary.toLowerCase() as Address,
    at: timestamp,
    receipt,
  };
}

export async function readLock(client: PublicClient, locks: Address, id: bigint) {
  return client.readContract({ address: locks, abi: locksAbi, functionName: "getLock", args: [id] });
}
