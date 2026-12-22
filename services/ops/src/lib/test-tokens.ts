import type { Address } from "@kireal/engine";
import { parseAbi, type PublicClient } from "viem";
import { write } from "./calls.ts";
import type { Wallet } from "./wallets.ts";

/** contracts/test/infra/TestTokens.sol. Anyone can mint these, so they never go anywhere near mainnet. */
export const testTokenAbi = parseAbi([
  "function mint(address to, uint256 amount) external",
  "function burn(uint256 amount) external",
  "function approve(address spender, uint256 amount) external returns (bool)",
  "function transfer(address to, uint256 amount) external returns (bool)",
  "function balanceOf(address account) external view returns (uint256)",
  "function totalSupply() external view returns (uint256)",
]);

export async function mint(client: PublicClient, wallet: Wallet, token: Address, amount: bigint): Promise<void> {
  const args = [wallet.account.address, amount] as const;
  await write(client, wallet, { address: token, abi: testTokenAbi, functionName: "mint", args });
}
export async function approve(
  client: PublicClient,
  wallet: Wallet,
  token: Address,
  spender: Address,
  amount: bigint,
): Promise<void> {
  await write(client, wallet, { address: token, abi: testTokenAbi, functionName: "approve", args: [spender, amount] });
}
export function balanceOf(client: PublicClient, token: Address, account: Address): Promise<bigint> {
  return client.readContract({ address: token, abi: testTokenAbi, functionName: "balanceOf", args: [account] });
}
