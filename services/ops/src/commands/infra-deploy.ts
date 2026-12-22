import { checkContracts } from "@kireal/chain";
import type { Command } from "../context.ts";
import { infraSteps } from "../lib/infra.ts";
import { send } from "../lib/send.ts";

/**
 * Puts Uniswap's own contracts, test tokens and two hooks on a test network (docs/10 section 3). It continues with the
 * first nonce that hasn't been used. Mainnet has the real ones, so it refuses to run there.
 */
export const infraDeploy: Command = async ({ env, log, chain, client, wallets }) => {
  if (env.APP_ENV === "production" || chain.chainId === 4663) throw new Error("This is only for test networks");
  const wallet = wallets.testInfra;
  if (!wallet) throw new Error("There is no TestInfra wallet here");
  const owner = wallet.account.address;
  const steps = infraSteps(env.CONTRACTS_DIR, owner, chain.uniswap.weth);

  const first = await client.getTransactionCount({ address: owner });
  let gas = 0n;
  for (const { nonce, name, address, to, data } of steps) {
    if (nonce >= first) {
      const receipt = await send(client, wallet, { to, data, nonce });
      gas += receipt.gasUsed;
      log.info({ name, address, tx: receipt.transactionHash }, "deployed");
    }
    const code = await client.getCode({ address });
    if (code === undefined || code === "0x") throw new Error(`${name} isn't at ${address}`);
  }
  // The same checks as for the real contracts on mainnet: who refers to whom, symbols and decimals.
  const checks = await checkContracts(client, chain);
  for (const check of checks.filter((c) => !c.passed)) log.error(check, "check failed");
  const addresses = Object.fromEntries(steps.map((s) => [s.name, s.address]));
  return { passed: checks.every((c) => c.passed), summary: { owner, addresses, gas, checks: checks.length } };
};
