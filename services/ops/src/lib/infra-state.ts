import type { Address } from "@kireal/engine";
import type { PublicClient } from "viem";
import type { OpsContext } from "../context.ts";
import { type InfraStep, infraSteps } from "./infra.ts";

/** The hooks go through a contract that may not exist yet, so their gas can't be estimated beforehand. */
const HOOK_GAS = 1_500_000n;

export async function hasCode(client: PublicClient, address: Address): Promise<boolean> {
  return ((await client.getCode({ address })) ?? "0x") !== "0x";
}

/** The parts of the test infrastructure (docs/10 section 3), and which of them are missing. */
export async function infraState({ env, chain, client, wallets }: OpsContext) {
  if (env.APP_ENV === "production" || chain.chainId === 4663) throw new Error("This is only for test networks");
  const wallet = wallets.testInfra;
  if (!wallet) throw new Error("There is no TestInfra wallet here");
  const steps = infraSteps(env.CONTRACTS_DIR, wallet.account.address, chain.uniswap.weth);
  const there = await Promise.all(steps.map(({ address }) => hasCode(client, address)));
  return { wallet, steps, missing: steps.filter((_, i) => !there[i]) };
}

export async function gasFor(client: PublicClient, account: Address, steps: readonly InfraStep[]): Promise<bigint> {
  const each = await Promise.all(
    steps.map(({ to, data }) => (to === null ? client.estimateGas({ account, to, data }) : HOOK_GAS)),
  );
  return each.reduce((sum, gas) => sum + gas, 0n);
}
export async function infraGas(context: OpsContext): Promise<bigint> {
  const { wallet, missing } = await infraState(context);
  return gasFor(context.client, wallet.account.address, missing);
}
