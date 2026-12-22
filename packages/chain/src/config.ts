import type { Address } from "@kireal/engine";

/** The zero address stands for ETH, as in Uniswap v4 and in snapshots. */
export const ETH: Address = "0x0000000000000000000000000000000000000000";
export const DEAD: Address = "0x000000000000000000000000000000000000dead";
export const MULTICALL3: Address = "0xca11bde05977b3631167028862be2a173976ca11";

export type QuoteAsset = "ETH" | "USDG";

export const QUOTE_DECIMALS: Readonly<Record<QuoteAsset, number>> = { ETH: 18, USDG: 6 };

/** Every contract that a report reads. */
export interface UniswapContracts {
  /** Only used to mention that a token also has a v2 pair. Null where v2 doesn't exist. */
  readonly v2Factory: Address | null;
  readonly v3Factory: Address;
  readonly v3Quoter: Address;
  readonly poolManager: Address;
  readonly stateView: Address;
  readonly v4Quoter: Address;
  /** Asks several questions in one call, like Multicall3, but with a gas limit for each one. */
  readonly multicall: Address;
  readonly weth: Address;
  /** Null where USDG doesn't exist. Those chains only have ETH reports. */
  readonly usdg: Address | null;
}
export interface KirealContracts {
  readonly math: Address;
  readonly locks: Address;
  readonly reports: Address;
}
export interface ChainConfig {
  readonly chainId: number;
  readonly uniswap: UniswapContracts;
  /** The block where PoolManager was deployed. Pools can't be older. */
  readonly poolManagerBlock: bigint;
}

/**
 * Robinhood Chain. The Uniswap addresses are those in Uniswap/contracts, deployments/4663.md. `ops check-contracts`
 * confirms them on the chain, together with how they refer to each other.
 */
export const MAINNET: ChainConfig = {
  chainId: 4663,
  uniswap: {
    v2Factory: "0x8bceaa40b9acdfaedf85adf4ff01f5ad6517937f",
    v3Factory: "0x1f7d7550b1b028f7571e69a784071f0205fd2efa",
    v3Quoter: "0x33e885ed0ec9bf04ecfb19341582aadcb4c8a9e7",
    poolManager: "0x8366a39cc670b4001a1121b8f6a443a643e40951",
    stateView: "0xf3334192d15450cdd385c8b70e03f9a6bd9e673b",
    v4Quoter: "0x8dc178efb8111bb0973dd9d722ebeff267c98f94",
    multicall: "0x282a3c4d320cc7f0d5eaf56b8029e4b88338f0a3",
    weth: "0x0bd7d308f8e1639fab988df18a8011f41eacad73",
    usdg: "0x5fc5360d0400a0fd4f2af552add042d716f1d168",
  },
  poolManagerBlock: 9070n,
};

export const TESTNET_ID = 46630;
export const TESTNET_WETH: Address = "0x7943e237c7f95da44e0301572d358911207852fa";

/** The assets that a token can be sold for on this chain. */
export function quoteAssets(contracts: UniswapContracts): readonly QuoteAsset[] {
  return contracts.usdg === null ? ["ETH"] : ["ETH", "USDG"];
}
/** The currencies that pools use for an asset. ETH and WETH count as the same thing (docs/04 section 1). */
export function quoteTokens(contracts: UniswapContracts, quote: QuoteAsset): readonly Address[] {
  if (quote === "ETH") return [ETH, contracts.weth];
  return contracts.usdg === null ? [] : [contracts.usdg];
}
