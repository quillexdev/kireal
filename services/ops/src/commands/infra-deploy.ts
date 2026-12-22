import { checkContracts } from "@kireal/chain";
import type { Address } from "@kireal/engine";
import type { PublicClient } from "viem";
import type { Command } from "../context.ts";
import { costOf, topUp } from "../lib/funding.ts";
import { type InfraStep, infraSteps } from "../lib/infra.ts";
import { send } from "../lib/send.ts";

/** The hooks go through a contract that may not exist yet, so their gas can't be estimated beforehand. */
const HOOK_GAS = 1_500_000n;

async function gasFor(client: PublicClient, account: Address, steps: readonly InfraStep[]): Promise<bigint> {
  const each = await Promise.all(
    steps.map(({ to, data }) => (to === null ? client.estimateGas({ account, to, data }) : HOOK_GAS)),
  );
  return each.reduce((sum, gas) => sum + gas, 0n);
}

/**
 * Puts Uniswap's own contracts, test tokens and hooks on a test network (docs/10 section 3). It skips what is already
 * there. Mainnet has the real ones, so it refuses to run there.
 */
export const infraDeploy: Command = async (context) => {
  const { env, log, chain, client, wallets } = context;
  if (env.APP_ENV === "production" || chain.chainId === 4663) throw new Error("This is only for test networks");
  const wallet = wallets.testInfra;
  if (!wallet) throw new Error("There is no TestInfra wallet here");
  const owner = wallet.account.address;
  const steps = infraSteps(env.CONTRACTS_DIR, owner, chain.uniswap.weth);

  const exists = async (address: Address) => ((await client.getCode({ address })) ?? "0x") !== "0x";
  const there = await Promise.all(steps.map(({ address }) => exists(address)));
  const left = steps.filter((_, i) => !there[i]);
  const first = await client.getTransactionCount({ address: owner });
  // An address belongs to a nonce, and one that is used can't be used again.
  const lost = left.find(({ nonce }) => nonce !== null && nonce < first);
  if (lost) throw new Error(`${lost.name} isn't at ${lost.address}, but the wallet has already used its nonce`);
  if (left.length > 0) {
    const [needed, gasPrice] = await Promise.all([gasFor(client, owner, left), client.getGasPrice()]);
    await topUp(context, wallet, costOf(needed, gasPrice));
  }
  let gas = 0n;
  for (const { nonce, name, address, to, data } of left) {
    const receipt = await send(client, wallet, { to, data, ...(nonce !== null && { nonce }) });
    if (!(await exists(address))) throw new Error(`${name} isn't at ${address}`);
    gas += receipt.gasUsed;
    log.info({ name, address, tx: receipt.transactionHash }, "deployed");
  }
  // The same checks as for the real contracts on mainnet: who refers to whom, symbols and decimals.
  const checks = await checkContracts(client, chain);
  for (const check of checks.filter((c) => !c.passed)) log.error(check, "check failed");
  const addresses = Object.fromEntries(steps.map((s) => [s.name, s.address]));
  return { passed: checks.every((c) => c.passed), summary: { owner, addresses, gas, checks: checks.length } };
};
