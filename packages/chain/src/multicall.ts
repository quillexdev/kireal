import { type Address, type Hex, KirealError } from "@kireal/engine";
import {
  type Abi,
  type AbiStateMutability,
  BaseError,
  type ContractFunctionArgs,
  type ContractFunctionName,
  type ContractFunctionReturnType,
  type DecodeFunctionResultParameters,
  decodeFunctionResult,
  type EncodeFunctionDataParameters,
  encodeFunctionData,
  type PublicClient,
  RpcRequestError,
} from "viem";
import { multicallAbi } from "./abis.ts";
import { type BlockRef, readBlock } from "./blocks.ts";
import { MULTICALL3 } from "./config.ts";

/** A question for a contract, and how to read the answer. */
export interface Call<T> {
  readonly to: Address;
  readonly data: Hex;
  /** Throws if the answer doesn't have the expected form. */
  readonly decode: (data: Hex) => T;
  /** Roughly how much gas it takes. Questions share a request until half of the request's gas is planned for. */
  readonly gas: number;
}
/** A refusal is an answer too. `reason` is what the contract said, which can be nothing. */
export type Answer<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly reason: Hex };

/** docs/06 section 4. */
export const MAX_CALLS = 500;
/** The most that every RPC in docs/10 gives one call. It's always sent, so that two sources can't differ in it. */
export const CALL_GAS = 50_000_000n;
const READ_GAS = 40_000;
/** Requests that may be on their way to one source at the same time. */
const MAX_PARALLEL = 6;

/** A question that an ABI describes. */
export function ask<
  const A extends Abi,
  N extends ContractFunctionName<A>,
  const P extends ContractFunctionArgs<A, AbiStateMutability, N>,
>(
  to: Address,
  abi: A,
  functionName: N,
  args: P,
  gas = READ_GAS,
): Call<ContractFunctionReturnType<A, AbiStateMutability, N, P>> {
  const question = { abi, functionName, args };
  return {
    to,
    gas,
    data: encodeFunctionData(question as unknown as EncodeFunctionDataParameters),
    decode: (data) =>
      decodeFunctionResult({ ...question, data } as unknown as DecodeFunctionResultParameters) as ReturnType<
        Call<ContractFunctionReturnType<A, AbiStateMutability, N, P>>["decode"]
      >,
  };
}

/** The same question, with something else made of its answer. */
export function mapped<T, U>(call: Call<T>, convert: (value: T) => U): Call<U> {
  return { to: call.to, data: call.data, gas: call.gas, decode: (data) => convert(call.decode(data)) };
}

/** What one report may use, over all of its sources (docs/02 section 7). */
export class RequestBudget {
  used = 0;

  constructor(
    readonly limit = 400,
    /** When the report has to be finished, in the time of `Date.now()`. */
    readonly deadline = Number.POSITIVE_INFINITY,
  ) {}

  spend(): void {
    if (Date.now() > this.deadline) throw new KirealError("REPORT_TIMEOUT");
    this.used++;
    if (this.used > this.limit) throw new KirealError("TOO_MANY_CALLS", { limit: this.limit });
  }
}

/** Whether a node said that the call itself failed. Every other error is about the node or the network. */
function isRefusal(error: unknown): boolean {
  const cause = error instanceof BaseError ? error.walk((e) => e instanceof RpcRequestError) : null;
  if (!(cause instanceof RpcRequestError)) return false;
  // Nodes use the same code when they don't have the state of this block.
  if (/state|trie|header|block|archive|pruned|too many|limit exceeded/i.test(cause.details)) return false;
  return cause.code === 3 || /revert|out of gas|gas uint64|invalid (opcode|jump)|stack/i.test(cause.details);
}

/**
 * Reads contracts at one block. Nothing can be read at another block through it, so a report can't mix two of them.
 */
export class BlockReader {
  private running = 0;
  private readonly waiting: (() => void)[] = [];

  constructor(
    private readonly client: PublicClient,
    readonly block: bigint,
    private readonly budget = new RequestBudget(),
  ) {}

  header(): Promise<BlockRef> {
    return this.request(() => readBlock(this.client, this.block));
  }

  hasCode(address: Address): Promise<boolean> {
    return this.request(async () => {
      const code = await this.client.getCode({ address, blockNumber: this.block });
      return code !== undefined && code !== "0x";
    });
  }

  /** For contracts that always answer. If one doesn't, something is wrong with it or with the source. */
  async all<T>(calls: readonly Call<T>[]): Promise<T[]> {
    const answers = await this.settle(calls);
    return answers.map((answer, i) => {
      if (answer.ok) return answer.value;
      const { to, data } = calls[i] as Call<T>;
      throw new Error(`${to} refused ${data.slice(0, 10)} at block ${this.block}: ${answer.reason.slice(0, 200)}`);
    });
  }

  /**
   * Every question may be refused on its own. One that fails next to others is asked again alone, because another one
   * may have used up the gas. `isFinal` recognizes the refusals that can't have that cause. `gas` is for each request.
   */
  async settle<T>(
    calls: readonly Call<T>[],
    { gas = CALL_GAS, isFinal = () => false }: { gas?: bigint; isFinal?: (reason: Hex) => boolean } = {},
  ): Promise<Answer<T>[]> {
    const answers = await Promise.all(
      inGroups(calls, Number(gas) / 2).map(async (group) => {
        const together = await this.aggregate(group, gas);
        return Promise.all(
          group.map(async (call, i): Promise<Answer<T>> => {
            const answer = together?.[i] ?? { ok: false, reason: "0x" };
            if (answer.ok || group.length === 1 || isFinal(answer.reason)) return answer;
            return (await this.aggregate([call], gas))?.[0] ?? { ok: false, reason: "0x" };
          }),
        );
      }),
    );
    return answers.flat();
  }

  /** One request. Null means that the questions failed as a whole, for example because they need too much gas. */
  private async aggregate<T>(calls: readonly Call<T>[], gas: bigint): Promise<Answer<T>[] | null> {
    const data = encodeFunctionData({
      abi: multicallAbi,
      functionName: "aggregate3",
      args: [calls.map((call) => ({ target: call.to, allowFailure: true, callData: call.data }))],
    });
    const answer = await this.request(async () => {
      try {
        return (await this.client.call({ to: MULTICALL3, data, gas, blockNumber: this.block })).data ?? "0x";
      } catch (error) {
        if (isRefusal(error)) return null;
        throw error;
      }
    });
    if (answer === null) return null;
    const results = decodeFunctionResult({ abi: multicallAbi, functionName: "aggregate3", data: answer });
    if (results.length !== calls.length) throw new Error("Multicall3 left out an answer");
    return results.map(({ success, returnData }, i) => {
      if (!success) return { ok: false, reason: returnData };
      try {
        return { ok: true, value: (calls[i] as Call<T>).decode(returnData) };
      } catch {
        return { ok: false, reason: "0x" };
      }
    });
  }

  /** Counts a request, and lets it wait while too many others are running. */
  private async request<T>(send: () => Promise<T>): Promise<T> {
    if (this.running < MAX_PARALLEL) this.running++;
    else await new Promise<void>((next) => this.waiting.push(next));
    try {
      this.budget.spend();
      return await send();
    } finally {
      // The place goes straight to the next one in line.
      const next = this.waiting.shift();
      if (next) next();
      else this.running--;
    }
  }
}

/** Splits questions, in their order, so that no group has more than `most` gas or MAX_CALLS members. */
function inGroups<T>(calls: readonly Call<T>[], most: number): Call<T>[][] {
  const groups: Call<T>[][] = [];
  let planned = 0;
  for (const call of calls) {
    const last = groups.at(-1);
    if (last && last.length < MAX_CALLS && planned + call.gas <= most) {
      last.push(call);
      planned += call.gas;
    } else {
      groups.push([call]);
      planned = call.gas;
    }
  }
  return groups;
}
