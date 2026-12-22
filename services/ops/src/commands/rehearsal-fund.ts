import { parseEther } from "viem";
import type { Command } from "../context.ts";
import { privateChain } from "../lib/anvil.ts";

/** rehearsal-fund <ETH>: sends ETH to the Treasury on the private chain, as the owner will do on the real networks. */
export const rehearsalFund: Command = async (context, [amount = ""]) => {
  if (!/^\d+(\.\d+)?$/.test(amount)) throw new Error("Usage: rehearsal-fund <ETH>");
  const chain = await privateChain(context);
  const treasury = context.wallets.treasury.account.address;
  const tx = await chain.pay(treasury, parseEther(amount));
  return { passed: true, summary: { treasury, amount, tx } };
};
