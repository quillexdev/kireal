import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Hex } from "@kireal/engine";
import { type Abi, keccak256 } from "viem";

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

/**
 * Fails unless this image holds the code of Kireal's contracts that was tested. contracts/script/check-build.mjs has
 * written its hashes into the repo (D-101). Every network gets its contracts from an image of its own.
 */
export function requireTestedCode(root: string): void {
  const tested: Record<string, unknown> = JSON.parse(readFileSync(join(root, "code.json"), "utf8"));
  for (const name of ["KirealMath", "KirealLocks", "KirealReports"]) {
    const { deployed } = readArtifact(root, name);
    if (deployed === null || keccak256(deployed) !== tested[name]) {
      throw new Error(`The ${name} in this image isn't the one that was tested`);
    }
  }
}

export function readArtifact(root: string, name: string): Artifact {
  const read = (path: string) => JSON.parse(readFileSync(join(root, path), "utf8"));
  if (OFFICIAL.has(name)) {
    const { abi, bytecode } = read(`test/artifacts/${name}.json`);
    return { name, abi, bytecode, deployed: null };
  }
  const { abi, bytecode, deployedBytecode } = read(`out/${FILES[name] ?? name}.sol/${name}.json`);
  return { name, abi, bytecode: bytecode.object, deployed: deployedBytecode.object };
}
