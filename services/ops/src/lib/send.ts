import type { Address, Hex } from "@kireal/engine";
import { type EstimateGasParameters, type PublicClient, size, type TransactionReceipt, toHex } from "viem";
import type { Wallet } from "./wallets.ts";

export interface Request {
  /** Null creates a contract. */
  readonly to: Address | null;
  readonly data?: Hex;
  readonly value?: bigint;
  readonly nonce?: number;
  /** Without it the RPC estimates the gas, which also proves that the transaction works. */
  readonly gas?: bigint;
}

/** What a transaction may cost at most. A node only takes it from a wallet that has all of that. */
export interface Limits {
  readonly gas: bigint;
  readonly maxFeePerGas: bigint;
  readonly maxPriorityFeePerGas: bigint;
}

/** Room for prices that move between the estimate and the block. On this chain, gas also pays for data on Ethereum. */
const withRoom = (gas: bigint) => (gas * 13n) / 10n;

/** What a node says about a transaction, with room for a rise. `gas` takes the place of its estimate. */
export async function limitsOf(client: PublicClient, call: EstimateGasParameters, gas?: bigint): Promise<Limits> {
  const [limit, fees] = await Promise.all([
    gas ?? client.estimateGas(call).then(withRoom),
    client.estimateFeesPerGas(),
  ]);
  return { gas: limit, maxFeePerGas: fees.maxFeePerGas * 2n, maxPriorityFeePerGas: fees.maxPriorityFeePerGas };
}

/**
 * Sends one transaction and waits until it is in a block. An estimate runs the transaction first, so one that would
 * fail is never sent and doesn't use up a nonce.
 */
export async function send(
  client: PublicClient,
  wallet: Wallet,
  request: Request,
  limits?: Limits,
): Promise<TransactionReceipt> {
  const { to, data, value = 0n } = request;
  const account = wallet.account;
  const nonce = request.nonce ?? (await client.getTransactionCount({ address: account.address, blockTag: "pending" }));
  const call = { to, value, ...(data === undefined ? {} : { data }) };
  const hash = await wallet.sendTransaction({
    ...call,
    nonce,
    ...(limits ?? (await limitsOf(client, { account, ...call }, request.gas))),
  });
  const receipt = await client.waitForTransactionReceipt({ hash, pollingInterval: 500, timeout: 120_000 });
  if (receipt.status !== "success") throw new Error(`Transaction ${hash} of ${account.address} failed on the chain`);
  return receipt;
}

/**
 * Sends transactions that depend on each other without waiting for each one, so that a block can hold many. Every one
 * needs the gas that its code may use, because it can't be estimated before the ones ahead of it are in a block.
 */
export async function sendAll(
  client: PublicClient,
  wallet: Wallet,
  requests: readonly Request[],
): Promise<TransactionReceipt[]> {
  const { account } = wallet;
  const to = account.address;
  // Gas also pays for the bytes that go to Ethereum. Random ones can't be compressed, so no others cost more.
  const sample = toHex(crypto.getRandomValues(new Uint8Array(1_024)));
  const [first, fees, empty, full] = await Promise.all([
    client.getTransactionCount({ address: to, blockTag: "pending" }),
    client.estimateFeesPerGas(),
    client.estimateGas({ account, to }),
    client.estimateGas({ account, to, data: sample }),
  ]);
  const perByte = (full - empty) / 1_024n + 1n;
  const hashes: Hex[] = [];
  for (const [i, { to, data = "0x", value = 0n, gas }] of requests.entries()) {
    if (gas === undefined) throw new Error("Transactions that are sent together need their gas");
    hashes.push(
      await wallet.sendTransaction({
        to,
        value,
        data,
        nonce: first + i,
        gas: gas + empty * 2n + perByte * BigInt(size(data)) * 2n,
        maxFeePerGas: fees.maxFeePerGas * 2n,
        maxPriorityFeePerGas: fees.maxPriorityFeePerGas,
      }),
    );
  }
  // Once the last one is in a block, all of them are.
  const receipts: TransactionReceipt[] = [];
  for (const hash of hashes.toReversed()) {
    receipts.unshift(await client.waitForTransactionReceipt({ hash, pollingInterval: 500, timeout: 120_000 }));
  }
  const failed = receipts.findIndex(({ status }) => status !== "success");
  if (failed >= 0) {
    throw new Error(`Transaction ${failed + 1} of ${requests.length} failed on the chain: ${hashes[failed]}`);
  }
  return receipts;
}
