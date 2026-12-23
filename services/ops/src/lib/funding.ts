import type { OpsContext } from "../context.ts";
import { limitsOf, send, sendAll } from "./send.ts";
import type { Wallet } from "./wallets.ts";

/** Gas that transactions need, by estimate, with its price now. Prices can double before the last one is sent. */
export function costOf(gas: bigint, gasPrice: bigint): bigint {
  return gas * gasPrice * 2n;
}

/**
 * Makes sure that Kireal's own wallets have at least `wanted` each. The Treasury pays, and only after its first three
 * transactions have created the contracts, because their addresses depend on that order (docs/11 section 6).
 */
export async function topUpAll(
  { client, log, wallets: { treasury, ...others } }: OpsContext,
  receivers: readonly Wallet[],
  wanted: bigint,
): Promise<bigint> {
  const own = [others.testInfra, others.canary, ...others.tests];
  if (receivers.some((wallet) => !own.includes(wallet))) throw new Error("The Treasury only pays Kireal's own wallets");
  const missing = await Promise.all(
    receivers.map(async ({ account: { address } }) => ({
      to: address,
      value: wanted - (await client.getBalance({ address })),
    })),
  );
  const payments = missing.filter(({ value }) => value > 0n);
  if (payments.length === 0) return 0n;
  const nonce = await client.getTransactionCount({ address: treasury.account.address });
  if (nonce < 3) throw new Error("The Treasury may not send anything before the three contracts exist");
  // A payment runs no code.
  await sendAll(
    client,
    treasury,
    payments.map((payment) => ({ ...payment, gas: 0n })),
  );
  const total = payments.reduce((sum, { value }) => sum + value, 0n);
  log.info({ wallets: payments.length, value: String(total) }, "funded wallets from the Treasury");
  return total;
}
export function topUp(context: OpsContext, wallet: Wallet, wanted: bigint): Promise<bigint> {
  return topUpAll(context, [wallet], wanted);
}

/**
 * Sends what a wallet has left to the Treasury, so that everything is in one place. What this payment may cost at most
 * stays behind. Only a node knows that, because on this chain gas also pays for data on Ethereum.
 */
export async function giveBack({ client, log, wallets }: OpsContext, wallet: Wallet): Promise<void> {
  const [from, to] = [wallet.account.address, wallets.treasury.account.address];
  const balance = await client.getBalance({ address: from });
  if (balance === 0n) return;
  // Only the address: with the account, viem adds a price, and nobody can pay that on top of everything that is there.
  const limits = await limitsOf(client, { account: from, to, value: balance });
  const value = balance - limits.gas * limits.maxFeePerGas;
  if (value <= 0n) return;
  await send(client, wallet, { to, value }, limits);
  log.info({ from, value: String(value) }, "a wallet has sent the rest back to the Treasury");
}

/** Takes back what is left in the test wallets while none of them is in use. If one can't pay, it just keeps it. */
export async function collect(context: OpsContext): Promise<void> {
  const { life, log, wallets } = context;
  await Promise.all(
    wallets.tests.map((wallet) =>
      giveBack(context, wallet).catch((err) => {
        life.signal.throwIfAborted();
        log.warn({ err, from: wallet.account.address }, "a test wallet couldn't send the rest back");
      }),
    ),
  );
}
