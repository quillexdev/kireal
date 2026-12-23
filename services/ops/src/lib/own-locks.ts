import { ask, BlockReader, RequestBudget } from "@kireal/chain";
import { type Address, vested } from "@kireal/engine";
import { locksAbi } from "@kireal/engine/abi";
import { encodeFunctionData } from "viem";
import type { OpsContext } from "../context.ts";
import { costOf, topUp } from "./funding.ts";
import { lockEventsIn } from "./locks.ts";
import { sendAll } from "./send.ts";
import type { Wallet } from "./wallets.ts";

/** What a release of a test token may use. */
const RELEASE_GAS = 150_000n;
/** So many releases go out together. */
const BATCH = 40;

export interface OwnLock {
  readonly id: bigint;
  readonly token: Address;
  readonly total: bigint;
  readonly released: bigint;
  readonly start: bigint;
  readonly cliff: bigint;
  readonly duration: bigint;
}
export const endOf = ({ start, duration }: OwnLock) => start + duration;

/** Every lock that some of Kireal's own wallets have created, read from the contract itself. */
export async function locksBy({ client, contracts }: OpsContext, creators: readonly Wallet[]): Promise<OwnLock[]> {
  // Everybody's locks have to be read for that, and nobody can say how many there will be.
  const budget = new RequestBudget(Number.POSITIVE_INFINITY);
  const reader = new BlockReader(client, await client.getBlockNumber(), budget);
  const [count] = await reader.all([ask(contracts.locks, locksAbi, "lockCount", [])]);
  const ids = Array.from({ length: Number(count) }, (_, i) => BigInt(i + 1));
  const locks = await reader.all(ids.map((id) => ask(contracts.locks, locksAbi, "getLock", [id])));
  const lower = (address: string) => address.toLowerCase() as Address;
  const own = new Set(creators.map((wallet) => lower(wallet.account.address)));
  return locks.flatMap(({ creator, token, total, released, start, cliff, duration }, i) =>
    own.has(lower(creator))
      ? [{ id: ids[i] as bigint, token: lower(token), total, released, start, cliff, duration }]
      : [],
  );
}

/** Fails unless a payment is exactly what the engine says for the time of its block. */
export function checkPayment(lock: OwnLock, paid: bigint | undefined, at: bigint): void {
  const wanted = vested(lock.total, lock.start, lock.cliff, lock.duration, at) - lock.released;
  if (paid !== wanted) throw new Error(`Lock ${lock.id} paid ${paid ?? "nothing"}, and the engine says ${wanted}`);
}

/**
 * Releases what these locks can pay at a time, as any stranger could. A lock whose release is refused is an error, and
 * so is a payment that the engine doesn't agree with. Returns how many payments there were.
 */
export async function releaseAll(context: OpsContext, locks: readonly OwnLock[], now: bigint): Promise<number> {
  const { client, contracts, wallets } = context;
  const wallet = wallets.tests.at(-1);
  if (!wallet) throw new Error("There are no test wallets here");
  const due = locks.filter((lock) => vested(lock.total, lock.start, lock.cliff, lock.duration, now) > lock.released);
  for (let i = 0; i < due.length; i += BATCH) {
    const batch = due.slice(i, i + BATCH);
    // As much again, because every transaction also pays for its bytes.
    await topUp(context, wallet, costOf(2n * RELEASE_GAS * BigInt(batch.length), await client.getGasPrice()));
    const receipts = await sendAll(
      client,
      wallet,
      batch.map(({ id }) => ({
        to: contracts.locks,
        data: encodeFunctionData({ abi: locksAbi, functionName: "release", args: [id] }),
        gas: RELEASE_GAS,
      })),
    );
    for (const [j, receipt] of receipts.entries()) {
      const { timestamp } = await client.getBlock({ blockNumber: receipt.blockNumber });
      const [payment] = lockEventsIn(receipt, contracts.locks, "LockReleased");
      checkPayment(batch[j] as OwnLock, payment?.args.amount, timestamp);
    }
  }
  return due.length;
}
