import type { Address, Hex } from "@kireal/engine";
import {
  type Abi,
  createPublicClient,
  custom,
  decodeFunctionData,
  encodeFunctionResult,
  hexToBigInt,
  type PublicClient,
  RpcRequestError,
  toHex,
} from "viem";
import { multicallAbi } from "./abis.ts";
import { MULTICALL3 } from "./config.ts";

/** What a contract does when it refuses a call. */
export class Revert extends Error {
  constructor(readonly data: Hex = "0x") {
    super("reverted");
  }
}
export type FakeContract = (data: Hex) => Hex;

/** A contract made of plain functions. One that isn't there refuses the call. */
export function contract(abi: Abi, functions: Readonly<Record<string, (...args: never[]) => unknown>>): FakeContract {
  return (data) => {
    const { functionName, args = [] } = decodeFunctionData({ abi, data });
    const work = functions[functionName] as ((...args: readonly unknown[]) => unknown) | undefined;
    if (!work) throw new Revert();
    return encodeFunctionResult({ abi, functionName, result: work(...args) } as Parameters<
      typeof encodeFunctionResult
    >[0]);
  };
}

/** A chain in memory, for tests. It answers the few questions that this package asks a node. */
export class FakeChain {
  readonly contracts = new Map<Address, FakeContract>();
  /** Every request, with the block that it was about. */
  readonly requests: { readonly method: string; readonly block: bigint; readonly calls: number }[] = [];
  block = 1_000n;
  timestamp = 1_800_000_000n;
  /** Runs before each request. It may throw what a node would answer. */
  before: (method: string, calls: readonly { to: Address; data: Hex }[]) => void | Promise<void> = () => {};

  hashOf(block: bigint): Hex {
    return toHex(block, { size: 32 });
  }

  readonly client: PublicClient = createPublicClient({
    cacheTime: 0,
    ccipRead: false,
    transport: custom({ request: (request) => this.answer(request as never) }, { retryCount: 0 }),
  });

  private async answer({ method, params }: { method: string; params: readonly unknown[] }): Promise<unknown> {
    if (method === "eth_chainId") return "0xb626";
    const at = params[method === "eth_getBlockByNumber" ? 0 : 1] as Hex | "latest";
    const block = at === "latest" ? this.block : hexToBigInt(at);
    const calls =
      method === "eth_call"
        ? decodeFunctionData({ abi: multicallAbi, data: (params[0] as { data: Hex }).data }).args[0]
        : [];
    this.requests.push({ method, block, calls: calls.length });
    await this.before(
      method,
      calls.map(({ target, callData }) => ({ to: target.toLowerCase() as Address, data: callData })),
    );
    if (method === "eth_getBlockByNumber") {
      if (block > this.block) return null;
      const header = { number: toHex(block), hash: this.hashOf(block), timestamp: toHex(this.timestamp) };
      return { ...header, transactions: [], difficulty: "0x0", gasLimit: "0x0", gasUsed: "0x0", size: "0x0" };
    }
    if (method === "eth_getCode") return this.contracts.has(params[0] as Address) ? "0x01" : "0x";
    if (method !== "eth_call" || (params[0] as { to: Address }).to !== MULTICALL3) throw new Error(`Unknown ${method}`);
    const result = calls.map(({ target, callData }) => {
      const work = this.contracts.get(target.toLowerCase() as Address);
      // A call to an address without code succeeds, and returns nothing.
      if (!work) return { success: true, returnData: "0x" as Hex };
      try {
        return { success: true, returnData: work(callData) };
      } catch (error) {
        if (error instanceof Revert) return { success: false, returnData: error.data };
        throw error;
      }
    });
    return encodeFunctionResult({ abi: multicallAbi, functionName: "aggregate3", result });
  }
}

/** An error that a node answers with. */
export function nodeError(code: number, message: string): RpcRequestError {
  return new RpcRequestError({ body: {}, url: "http://node", error: { code, message } });
}
