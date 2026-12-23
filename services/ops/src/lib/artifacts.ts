import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Hex } from "@kireal/engine";
import type { Abi } from "viem";

export interface Artifact {
  readonly name: string;
  readonly abi: Abi;
  readonly bytecode: Hex;
  /** What ends up on the chain. Uniswap's packages don't include it. */
  readonly deployed: Hex | null;
}

/** Uniswap's own builds, copied from its npm packages (docs/03 section 8). Everything else is compiled in the image. */
const OFFICIAL = new Set([
  "UniswapV3Factory",
  "UniswapV3Pool",
  "QuoterV2",
  "PoolManager",
  "StateView",
  "V4Quoter",
  "UniswapInterfaceMulticall",
  "PoolModifyLiquidityTest",
  "PoolSwapTest",
]);
/** Contracts whose file has another name. */
const FILES: Record<string, string> = {
  PlainToken: "TestTokens",
  FeeToken: "TestTokens",
  NoReturnToken: "TestTokens",
  RudeToken: "TestTokens",
  FeeHook: "TestHooks",
  CountingHook: "TestHooks",
  LiquidityHook: "TestHooks",
  RefusingHook: "TestHooks",
  PromisingHook: "TestHooks",
  Create2Deployer: "TestHooks",
};

export function readArtifact(root: string, name: string): Artifact {
  const read = (path: string) => JSON.parse(readFileSync(join(root, path), "utf8"));
  if (OFFICIAL.has(name)) {
    const { abi, bytecode } = read(`test/artifacts/${name}.json`);
    return { name, abi, bytecode, deployed: null };
  }
  const { abi, bytecode, deployedBytecode } = read(`out/${FILES[name] ?? name}.sol/${name}.json`);
  return { name, abi, bytecode: bytecode.object, deployed: deployedBytecode.object };
}
