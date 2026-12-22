import type { OpsContext } from "../context.ts";
import { send } from "./send.ts";
import type { Wallet } from "./wallets.ts";

/** Gas that transactions need, by estimate, with its price now. Prices can double before the last one is sent. */
export function costOf(gas: bigint, gasPrice: bigint): bigint {
  return gas * gasPrice * 2n;
}

/**
 * Makes sure that one of Kireal's own wallets has at least `wanted`. The Treasury pays, and only after its first three
 * transactions have created the contracts, because their addresses depend on that order (docs/11 section 6).
 */
export async function topUp(
  { client, log, wallets: { treasury, ...others } }: OpsContext,
  wallet: Wallet,
  wanted: bigint,
): Promise<bigint> {
  const own = [others.testInfra, others.canary, ...others.tests];
  if (!own.includes(wallet)) throw new Error("The Treasury only pays Kireal's own wallets");
  const address = wallet.account.address;
  const balance = await client.getBalance({ address });
  if (balance >= wanted) return 0n;
  const nonce = await client.getTransactionCount({ address: treasury.account.address });
  if (nonce < 3) throw new Error("The Treasury may not send anything before the three contracts exist");
  const value = wanted - balance;
  const { transactionHash } = await send(client, treasury, { to: address, value });
  log.info({ to: address, value: String(value), tx: transactionHash }, "funded a wallet from the Treasury");
  return value;
}
