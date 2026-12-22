import type { Address, Hex } from "@kireal/engine";
import { encodeAbiParameters, keccak256, parseAbiParameters } from "viem";
import { ETH, type UniswapContracts } from "./config.ts";

/** What identifies a v4 pool. Its ID is the hash of these five values. */
export interface V4PoolKey {
  readonly currency0: Address;
  readonly currency1: Address;
  readonly fee: number;
  readonly tickSpacing: number;
  readonly hooks: Address;
}
const KEY = parseAbiParameters("address, address, uint24, int24, address");

export function v4PoolId(key: V4PoolKey): Hex {
  return keccak256(encodeAbiParameters(KEY, [key.currency0, key.currency1, key.fee, key.tickSpacing, key.hooks]));
}

/** Whether a token could be sold in this pool for something that Kireal reports: ETH, WETH or USDG. */
export function hasQuoteAsset(pool: Pick<V4PoolKey, "currency0" | "currency1">, contracts: UniswapContracts): boolean {
  const quotes = [ETH, contracts.weth, contracts.usdg];
  return quotes.includes(pool.currency0) || quotes.includes(pool.currency1);
}
