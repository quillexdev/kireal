import { type UniswapContracts, type V4PoolKey, v3QuoterAbi, v4QuoterAbi } from "@kireal/chain";
import type { Address } from "@kireal/engine";
import { BaseError, ContractFunctionRevertedError, type PublicClient } from "viem";

export type QuotablePool =
  | { readonly kind: "v3"; readonly tokenIn: Address; readonly tokenOut: Address; readonly fee: number }
  | { readonly kind: "v4"; readonly key: V4PoolKey; readonly zeroForOne: boolean };

/** What Uniswap's quoter pays for an amount at a block. Null if it refuses. */
export async function quoteOf(
  client: PublicClient,
  { v3Quoter, v4Quoter }: UniswapContracts,
  pool: QuotablePool,
  amount: bigint,
  blockNumber: bigint,
): Promise<bigint | null> {
  try {
    if (pool.kind === "v3") {
      const { tokenIn, tokenOut, fee } = pool;
      const { result } = await client.simulateContract({
        address: v3Quoter,
        abi: v3QuoterAbi,
        functionName: "quoteExactInputSingle",
        args: [{ tokenIn, tokenOut, amountIn: amount, fee, sqrtPriceLimitX96: 0n }],
        blockNumber,
      });
      return result[0];
    }
    const { key, zeroForOne } = pool;
    const { result } = await client.simulateContract({
      address: v4Quoter,
      abi: v4QuoterAbi,
      functionName: "quoteExactInputSingle",
      args: [{ poolKey: key, zeroForOne, exactAmount: amount, hookData: "0x" }],
      blockNumber,
    });
    return result[0];
  } catch (error) {
    if (error instanceof BaseError && error.walk((e) => e instanceof ContractFunctionRevertedError)) return null;
    throw error;
  }
}
