import { checkContracts } from "@kireal/chain";
import type { Command } from "../context.ts";
import { costOf, topUp } from "../lib/funding.ts";
import { gasFor, hasCode, infraState } from "../lib/infra-state.ts";
import { send } from "../lib/send.ts";

/**
 * Puts Uniswap's own contracts, test tokens and hooks on a test network (docs/10 section 3). It skips what is already
 * there. Mainnet has the real ones, so it refuses to run there.
 */
export const infraDeploy: Command = async (context) => {
  const { log, chain, client } = context;
  const { wallet, steps, missing: left } = await infraState(context);
  const owner = wallet.account.address;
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
    if (!(await hasCode(client, address))) throw new Error(`${name} isn't at ${address}`);
    gas += receipt.gasUsed;
    log.info({ name, address, tx: receipt.transactionHash }, "deployed");
  }
  // The same checks as for the real contracts on mainnet: who refers to whom, symbols and decimals.
  const checks = await checkContracts(client, chain);
  for (const check of checks.filter((c) => !c.passed)) log.error(check, "check failed");
  const addresses = Object.fromEntries(steps.map((s) => [s.name, s.address]));
  return { passed: checks.every((c) => c.passed), summary: { owner, addresses, gas, checks: checks.length } };
};
