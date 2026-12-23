import { MAINNET } from "@kireal/chain";
import { getContractAddress } from "viem";
import { requireGate } from "../autopilot/peer.ts";
import type { Command } from "../context.ts";
import { requireTestedCode } from "../lib/artifacts.ts";
import { checkKirealContracts } from "../lib/check-kireal.ts";
import { forge } from "../lib/forge.ts";

/**
 * Deploys KirealMath, KirealLocks and KirealReports as the first three transactions of the Treasury (docs/11 sections
 * 6 and 8). It stops before sending anything if the code, an address, the network or the nonce isn't what it should be.
 */
export const contractsDeploy: Command = async (context) => {
  const { env, log, chain, contracts, client, wallets } = context;
  const treasury = wallets.treasury.account.address;
  requireTestedCode(env.CONTRACTS_DIR);
  if (chain.chainId === MAINNET.chainId) await requireGate(context);

  const expected = [contracts.math, contracts.locks, contracts.reports];
  const computed = expected.map((_, nonce) =>
    getContractAddress({ from: treasury, nonce: BigInt(nonce) }).toLowerCase(),
  );
  if (computed.join() !== expected.join())
    throw new Error("The addresses in the variables don't belong to this Treasury");
  const nonce = await client.getTransactionCount({ address: treasury });
  const codes = await Promise.all(expected.map((address) => client.getCode({ address })));
  const existing = codes.filter((code) => code !== undefined && code !== "0x").length;
  if (nonce < 3) {
    if (existing !== nonce) throw new Error(`The Treasury has nonce ${nonce}, but ${existing} contracts exist`);
    const key = env.DEPLOYER_PRIVATE_KEY;
    const options = {
      cwd: env.CONTRACTS_DIR,
      env: { DEPLOYER_PRIVATE_KEY: key, CHAIN_ID: String(chain.chainId), DEPLOY_RPC_URL: env.RPC_URLS_A[0] as string },
      log,
    };
    const script = ["script", "script/Deploy.s.sol:Deploy", "--rpc-url", "target", "--offline", "--non-interactive"];
    log.info({ treasury, nonce }, "simulating the deployment");
    await forge(script, options);
    log.info("sending the deployment");
    // The gas comes from the RPC, because on this chain it also pays for data on Ethereum, which a simulation misses.
    await forge([...script, "--broadcast", "--slow", "--skip-simulation", "--gas-estimate-multiplier", "150"], options);
  } else if (existing !== 3) {
    throw new Error(`The Treasury has nonce ${nonce}, but only ${existing} contracts exist. It needs a new wallet`);
  }

  const checks = await checkKirealContracts(client, contracts, env.CONTRACTS_DIR);
  for (const check of checks) log.info(check, check.passed ? "check passed" : "check failed");
  return { passed: checks.every((c) => c.passed), summary: { treasury, contracts, checks } };
};
