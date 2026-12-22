import type { Address, Hex } from "@kireal/engine";
import {
  encodeDeployData,
  encodeFunctionData,
  getContractAddress,
  getCreate2Address,
  keccak256,
  parseAbi,
  toHex,
} from "viem";
import { type Artifact, readArtifact } from "./artifacts.ts";

/** What each nonce of the TestInfra wallet creates (docs/10 section 3). The addresses follow from this order. */
const ORDER = [
  "weth",
  "v3Factory",
  "v3Quoter",
  "poolManager",
  "stateView",
  "v4Quoter",
  "modifyLiquidity",
  "swap",
  "v3Helper",
  "plainToken",
  "usdg",
  "feeToken",
  "noReturnToken",
  "deployer",
  "multicall",
] as const;
export type InfraName = (typeof ORDER)[number];
export type HookName = "feeHook" | "countingHook" | "liquidityHook" | "refusingHook" | "promisingHook";

/** The permission bits of a v4 hook's address that the test hooks use. */
const AFTER_ADD_LIQUIDITY = 1n << 10n;
const AFTER_SWAP = 1n << 6n;
const AFTER_SWAP_CHANGES_AMOUNTS = 1n << 2n;

export interface InfraStep {
  readonly name: InfraName | HookName;
  readonly address: Address;
  /** Null for a hook, which goes through the CREATE2 contract and has the same address at any time. */
  readonly nonce: number | null;
  /** Null creates the contract directly. */
  readonly to: Address | null;
  readonly data: Hex;
}

const deployerAbi = parseAbi(["function deploy(bytes32 salt, bytes code) returns (address at)"]);
const lower = (address: string) => address.toLowerCase() as Address;

export function infraAddress(owner: Address, name: InfraName): Address {
  return lower(getContractAddress({ from: owner, nonce: BigInt(ORDER.indexOf(name)) }));
}

/** Every transaction that builds the test infrastructure. `weth` is the one that the network already has, if any. */
export function infraSteps(contractsDir: string, owner: Address, weth: Address): InfraStep[] {
  const at = (name: InfraName) => infraAddress(owner, name);
  const build = (name: string, args: readonly unknown[] = []) => {
    const { abi, bytecode }: Artifact = readArtifact(contractsDir, name);
    return encodeDeployData({ abi, bytecode, args });
  };
  const manager = at("poolManager");
  const data: Record<InfraName, () => Hex> = {
    weth: () => build("TestWETH"),
    v3Factory: () => build("UniswapV3Factory"),
    v3Quoter: () => build("QuoterV2", [at("v3Factory"), weth]),
    poolManager: () => build("PoolManager", [owner]),
    stateView: () => build("StateView", [manager]),
    v4Quoter: () => build("V4Quoter", [manager]),
    modifyLiquidity: () => build("PoolModifyLiquidityTest", [manager]),
    swap: () => build("PoolSwapTest", [manager]),
    v3Helper: () => build("V3Helper"),
    plainToken: () => build("PlainToken", ["Test Token", "TEST", 18]),
    usdg: () => build("PlainToken", ["Test USDG", "USDG", 6]),
    feeToken: () => build("FeeToken"),
    noReturnToken: () => build("NoReturnToken"),
    deployer: () => build("Create2Deployer"),
    multicall: () => build("UniswapInterfaceMulticall"),
  };
  const created = ORDER.map((name, nonce) => ({ nonce, name, address: at(name), to: null, data: data[name]() }));
  const deployer = at("deployer");
  const hooks: Record<HookName, readonly [code: Hex, bits: bigint]> = {
    feeHook: [build("FeeHook", [manager]), AFTER_SWAP | AFTER_SWAP_CHANGES_AMOUNTS],
    countingHook: [build("CountingHook"), AFTER_SWAP],
    liquidityHook: [build("LiquidityHook"), AFTER_ADD_LIQUIDITY],
    refusingHook: [build("RefusingHook"), AFTER_SWAP],
    promisingHook: [build("PromisingHook"), AFTER_SWAP | AFTER_SWAP_CHANGES_AMOUNTS],
  };
  return [
    ...created,
    ...(Object.keys(hooks) as HookName[]).map((name) => {
      const [code, bits] = hooks[name];
      const { salt, address } = mineHookSalt(deployer, code, bits);
      const data = encodeFunctionData({ abi: deployerAbi, functionName: "deploy", args: [salt, code] });
      return { name, address, nonce: null, to: deployer, data };
    }),
  ];
}

/** A v4 hook's permissions are the last 14 bits of its address, so its address has to be searched for. */
export function mineHookSalt(deployer: Address, code: Hex, bits: bigint): { salt: Hex; address: Address } {
  const bytecodeHash = keccak256(code);
  for (let i = 0; i < 1_000_000; i++) {
    const salt = toHex(i, { size: 32 });
    const address = lower(getCreate2Address({ from: deployer, salt, bytecodeHash }));
    if ((BigInt(address) & 0x3fffn) === bits) return { salt, address };
  }
  throw new Error("No salt gives an address with these permissions");
}
