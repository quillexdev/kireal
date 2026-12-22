import type { Address } from "@kireal/engine";
import type { PublicClient } from "viem";
import { erc20Abi, stateViewAbi, v3FactoryAbi, v3QuoterAbi, v4QuoterAbi } from "./abis.ts";
import { type ChainConfig, MULTICALL3 } from "./config.ts";

export interface Check {
  readonly id: string;
  readonly passed: boolean;
  readonly detail: string;
}

/** Fee tiers that Uniswap has used on some chain. A factory only has pools for the ones that it enabled. */
const KNOWN_FEES = [100, 200, 300, 400, 500, 2500, 3000, 10000, 20000] as const;

/**
 * Confirms that every address is the contract we think it is. An address with code isn't enough: the quoters and the
 * reader also have to point to the same factory and pool manager as the ones we use.
 */
export async function checkContracts(client: PublicClient, config: ChainConfig): Promise<Check[]> {
  const { uniswap } = config;
  const read = async (id: string, expected: string, work: () => Promise<unknown>): Promise<Check> => {
    try {
      const actual = String(await work()).toLowerCase();
      return { id, passed: actual === expected.toLowerCase(), detail: actual === "" ? "empty" : actual };
    } catch (error) {
      return {
        id,
        passed: false,
        detail: error instanceof Error ? (error.message.split("\n")[0] ?? "") : String(error),
      };
    }
  };
  const hasCode = async (name: string, address: Address): Promise<Check> => {
    const code = await client.getCode({ address }).catch(() => undefined);
    const size = code === undefined ? 0 : (code.length - 2) / 2;
    return { id: `${name} has code`, passed: size > 0, detail: `${address}, ${size} bytes` };
  };
  const token = (name: string, address: Address, symbol: string, decimals: number) => [
    read(`${name}.symbol()`, symbol, () => client.readContract({ address, abi: erc20Abi, functionName: "symbol" })),
    read(`${name}.decimals()`, String(decimals), () =>
      client.readContract({ address, abi: erc20Abi, functionName: "decimals" }),
    ),
  ];
  return Promise.all([
    read("chain ID", String(config.chainId), () => client.getChainId()),
    hasCode("Multicall3", MULTICALL3),
    ...Object.entries(uniswap).flatMap(([name, address]) => (address ? [hasCode(name, address)] : [])),
    read("StateView.poolManager()", uniswap.poolManager, () =>
      client.readContract({ address: uniswap.stateView, abi: stateViewAbi, functionName: "poolManager" }),
    ),
    read("V4Quoter.poolManager()", uniswap.poolManager, () =>
      client.readContract({ address: uniswap.v4Quoter, abi: v4QuoterAbi, functionName: "poolManager" }),
    ),
    read("QuoterV2.factory()", uniswap.v3Factory, () =>
      client.readContract({ address: uniswap.v3Quoter, abi: v3QuoterAbi, functionName: "factory" }),
    ),
    read("QuoterV2.WETH9()", uniswap.weth, () =>
      client.readContract({ address: uniswap.v3Quoter, abi: v3QuoterAbi, functionName: "WETH9" }),
    ),
    ...token("WETH", uniswap.weth, "WETH", 18),
    ...(uniswap.usdg ? token("USDG", uniswap.usdg, "USDG", 6) : []),
  ]);
}

/** The v3 fee tiers that this factory accepts, with their tick spacing. */
export async function activeFeeTiers(client: PublicClient, factory: Address): Promise<Map<number, number>> {
  const spacings = await Promise.all(
    KNOWN_FEES.map((fee) =>
      client.readContract({ address: factory, abi: v3FactoryAbi, functionName: "feeAmountTickSpacing", args: [fee] }),
    ),
  );
  return new Map(KNOWN_FEES.flatMap((fee, i) => (spacings[i] ? [[fee, spacings[i]] as const] : [])));
}
