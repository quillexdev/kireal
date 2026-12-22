import type { Address, Hex } from "@kireal/engine";
import type { PublicClient, TransactionReceipt } from "viem";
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

/** Room for prices that move between the estimate and the block. On this chain, gas also pays for data on Ethereum. */
const withRoom = (gas: bigint) => (gas * 13n) / 10n;

/**
 * Sends one transaction and waits until it is in a block. An estimate runs the transaction first, so one that would
 * fail is never sent and doesn't use up a nonce.
 */
export async function send(client: PublicClient, wallet: Wallet, request: Request): Promise<TransactionReceipt> {
  const { to, data, value = 0n } = request;
  const account = wallet.account;
  const nonce = request.nonce ?? (await client.getTransactionCount({ address: account.address, blockTag: "pending" }));
  const call = { account, to, value, ...(data === undefined ? {} : { data }) };
  const [gas, fees] = await Promise.all([
    request.gas ?? client.estimateGas(call).then(withRoom),
    client.estimateFeesPerGas(),
  ]);
  const hash = await wallet.sendTransaction({
    to,
    value,
    ...(data === undefined ? {} : { data }),
    nonce,
    gas,
    maxFeePerGas: fees.maxFeePerGas * 2n,
    maxPriorityFeePerGas: fees.maxPriorityFeePerGas,
  });
  const receipt = await client.waitForTransactionReceipt({ hash, pollingInterval: 500, timeout: 120_000 });
  if (receipt.status !== "success") throw new Error(`Transaction ${hash} of ${account.address} failed on the chain`);
  return receipt;
}
