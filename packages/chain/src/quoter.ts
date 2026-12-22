import type { Address, Hex } from "@kireal/engine";
import { decodeErrorResult, parseAbi } from "viem";
import { v3QuoterAbi, v4QuoterAbi } from "./abis.ts";
import type { UniswapContracts } from "./config.ts";
import { ask, type Call, mapped } from "./multicall.ts";
import type { V4Pool } from "./pools-v4.ts";

/** Asks Uniswap what selling exactly `amount` of `token` in a v3 pool pays. */
export function askV3Quoter(
  { v3Quoter }: UniswapContracts,
  sale: { readonly token: Address; readonly quoteToken: Address; readonly fee: number; readonly amount: bigint },
  gas: number,
): Call<bigint> {
  const { token: tokenIn, quoteToken: tokenOut, fee, amount: amountIn } = sale;
  const params = { tokenIn, tokenOut, amountIn, fee, sqrtPriceLimitX96: 0n };
  return mapped(ask(v3Quoter, v3QuoterAbi, "quoteExactInputSingle", [params], gas), ([amountOut]) => amountOut);
}

/** Asks Uniswap what selling exactly `amount` in a v4 pool pays, with everything that the pool's hook does. */
export function askV4Quoter(
  { v4Quoter }: UniswapContracts,
  sale: { readonly pool: V4Pool; readonly zeroForOne: boolean; readonly amount: bigint },
  gas: number,
): Call<bigint> {
  const { currency0, currency1, fee, tickSpacing, hooks } = sale.pool;
  const poolKey = { currency0, currency1, fee, tickSpacing, hooks };
  const params = { poolKey, zeroForOne: sale.zeroForOne, exactAmount: sale.amount, hookData: "0x" } as const;
  return mapped(ask(v4Quoter, v4QuoterAbi, "quoteExactInputSingle", [params], gas), ([amountOut]) => amountOut);
}

const refusals = parseAbi([
  "error Error(string message)",
  "error NotEnoughLiquidity(bytes32 poolId)",
  "error UnexpectedRevertBytes(bytes revertData)",
  "error WrappedError(address target, bytes4 selector, bytes reason, bytes details)",
]);

/**
 * Why a quoter refused, or null if nobody said why. The latter also happens when the gas runs out. The v4 quoter and
 * PoolManager wrap what a hook says, so this looks inside.
 */
export function refusalReason(data: Hex, depth = 0): string | null {
  if (data === "0x") return null;
  // A hook can nest these for as long as it likes.
  if (depth > 3) return "nested";
  try {
    const refusal = decodeErrorResult({ abi: refusals, data });
    if (refusal.errorName === "UnexpectedRevertBytes") return refusalReason(refusal.args[0], depth + 1);
    if (refusal.errorName === "WrappedError") return refusalReason(refusal.args[2], depth + 1);
    if (refusal.errorName === "NotEnoughLiquidity") return refusal.errorName;
    // What QuoterV2 says when the pool gave no reason.
    if (refusal.args[0] === "Unexpected error") return null;
    return refusal.args[0].replace(/[^\x20-\x7e]/g, "").slice(0, 100) || "without text";
  } catch {
    return data.slice(0, 10);
  }
}
export const saysWhy = (data: Hex): boolean => refusalReason(data) !== null;
