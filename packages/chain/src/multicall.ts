import { type Address, type Hex, KirealError } from "@kireal/engine";
import {
  type Abi,
  type AbiStateMutability,
  type ContractFunctionArgs,
  type ContractFunctionName,
  type ContractFunctionReturnType,
  type DecodeFunctionResultParameters,
  decodeFunctionResult,
  type EncodeFunctionDataParameters,
  encodeFunctionData,
  type PublicClient,
} from "viem";
import { limitedCallAbi, multicallAbi } from "./abis.ts";
import { type BlockRef, readBlock } from "./blocks.ts";
import { isRefusal } from "./clients.ts";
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
export type Answer<T> =
  | { readonly ok: true; readonly value: T }
  /** `ranOut` means that the question used up its gas, so its real answer is unknown. */
  | { readonly ok: false; readonly reason: Hex; readonly ranOut?: true };

/** docs/06 section 4. */
export const MAX_CALLS = 500;
/** The most that every RPC in docs/10 gives one call. It's always sent, so that two sources can't differ in it. */
export const CALL_GAS = 50_000_000n;
const READ_GAS = 40_000;
/** What the questions of one unit may use together, see `limited`. The rest of a request's gas is for the multicall. */
export const UNIT_GAS = 45_000_000;
/** The most data in one request. One of the RPCs refuses a body of more than 256 KB, and hex doubles the size. */
const MAX_BYTES = 110_000;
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
  private closed = false;

  constructor(
    readonly limit = 400,
    /** When the report has to be finished, in the time of `Date.now()`. */
    readonly deadline = Number.POSITIVE_INFINITY,
    private readonly whole: RequestBudget | null = null,
  ) {}

  /** For work that may have to end earlier. What it uses counts here too. */
  part(): RequestBudget {
    return new RequestBudget(this.limit, this.deadline, this);
  }
  /** Allows no more requests. */
  close(): void {
    this.closed = true;
  }

  spend(): void {
    if (this.closed || Date.now() > this.deadline) throw new KirealError("REPORT_TIMEOUT");
    this.whole?.spend();
    this.used++;
    if (this.used > this.limit) throw new KirealError("TOO_MANY_CALLS", { limit: this.limit });
  }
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

  /** For contracts that always answer. If one doesn't, something is wrong with the source. */
  async all<T>(calls: readonly Call<T>[]): Promise<T[]> {
    const answers = await this.settle(calls);
    return answers.map((answer, i) => {
      if (answer.ok) return answer.value;
      const { to, data } = calls[i] as Call<T>;
      const detail = { contract: to, refused: data.slice(0, 10), reason: answer.reason.slice(0, 200) };
      throw new KirealError("UPSTREAM_UNAVAILABLE", { ...detail, block: String(this.block) });
    });
  }

  /**
   * Every question may be refused on its own. One that fails next to others is asked again alone, because another one
   * may have used up the gas. `gas` is for each request.
   */
  async settle<T>(calls: readonly Call<T>[], gas = CALL_GAS): Promise<Answer<T>[]> {
    const answers = await Promise.all(
      inGroups(calls, Number(gas) / 2).map(async (group) => {
        const together = await this.aggregate(group, gas);
        return Promise.all(
          group.map(async (call, i): Promise<Answer<T>> => {
            const answer = together?.[i] ?? { ok: false, reason: "0x" };
            if (answer.ok || group.length === 1) return answer;
            return (await this.aggregate([call], gas))?.[0] ?? { ok: false, reason: "0x" };
          }),
        );
      }),
    );
    return answers.flat();
  }

  /**
   * For questions that may need any amount of gas, because they run a hook or cross many ticks. The questions of a unit
   * share UNIT_GAS equally. However badly the contracts behind a unit behave, it takes at most one request of its own,
   * and the other units still get their answers.
   */
  async limited<T>(multicall: Address, units: readonly (readonly Call<T>[])[]): Promise<Answer<T>[][]> {
    const answers = units.map((unit) => unit.map((): Answer<T> | null => null));
    const questions = units.flatMap((unit, u) => unit.map((call, i) => ({ ...call, u, i })));
    const send = async (group: typeof questions, limitOf: (question: (typeof questions)[number]) => number) => {
      const results = await this.limitedRequest(
        multicall,
        group.map((call) => ({ ...call, limit: limitOf(call) })),
      );
      for (const [n, { u, i }] of group.entries()) (answers[u] as (Answer<T> | null)[])[i] = results[n] ?? null;
    };
    const share = ({ u }: { readonly u: number }) => Math.floor(UNIT_GAS / (units[u]?.length ?? 1));
    // First as many together as usually fit, with some room for each one.
    const usual = inGroups(questions, Number(CALL_GAS) / 2);
    await Promise.all(usual.map((group) => send(group, (call) => Math.min(3 * call.gas, share(call)))));
    // Whatever ran out of gas gets all that its unit can give it.
    const left = units.map((_, u) => questions.filter((q) => q.u === u && isOpen(answers[u]?.[q.i])));
    await Promise.all(left.filter((unit) => unit.length > 0).map((unit) => send(unit, share)));
    return answers.map((unit) => unit.map((answer) => answer ?? { ok: false, reason: "0x", ranOut: true }));
  }

  /** One request with a limit for each question. If it fails as a whole, there are no answers. */
  private async limitedRequest<T>(
    multicall: Address,
    calls: readonly (Call<T> & { readonly limit: number })[],
  ): Promise<Answer<T>[]> {
    const data = encodeFunctionData({
      abi: limitedCallAbi,
      functionName: "multicall",
      args: [calls.map((call) => ({ target: call.to, gasLimit: BigInt(call.limit), callData: call.data }))],
    });
    const answer = await this.call(multicall, data, CALL_GAS);
    if (answer === null) return [];
    const [, results] = decodeFunctionResult({ abi: limitedCallAbi, functionName: "multicall", data: answer });
    if (results.length !== calls.length) throw new Error("The multicall left out an answer");
    // The least that the multicall can have had left before each question. It gives no more than 63/64 of that.
    let left = Number(CALL_GAS) - 100_000 - 8 * data.length;
    return results.map(({ success, gasUsed, returnData }, i) => {
      const { limit, decode } = calls[i] as Call<T> & { readonly limit: number };
      const granted = Math.min(limit, (left * 63) / 64);
      left -= Number(gasUsed) + 5_000 + returnData.length;
      if (success) return decoded(decode, returnData);
      // Each contract on the way keeps 1/64 for itself, so a call that ran out hasn't used quite everything.
      const ranOut = Number(gasUsed) >= granted * 0.75;
      return { ok: false, reason: returnData, ...(ranOut && { ranOut }) };
    });
  }

  /** One request. Null means that the questions failed as a whole, for example because they need too much gas. */
  private async aggregate<T>(calls: readonly Call<T>[], gas: bigint): Promise<Answer<T>[] | null> {
    const data = encodeFunctionData({
      abi: multicallAbi,
      functionName: "aggregate3",
      args: [calls.map((call) => ({ target: call.to, allowFailure: true, callData: call.data }))],
    });
    const answer = await this.call(MULTICALL3, data, gas);
    if (answer === null) return null;
    const results = decodeFunctionResult({ abi: multicallAbi, functionName: "aggregate3", data: answer });
    if (results.length !== calls.length) throw new Error("Multicall3 left out an answer");
    return results.map(({ success, returnData }, i) =>
      success ? decoded((calls[i] as Call<T>).decode, returnData) : { ok: false, reason: returnData },
    );
  }

  /** What a contract returns, or null if it refuses. */
  private call(to: Address, data: Hex, gas: bigint): Promise<Hex | null> {
    return this.request(async () => {
      try {
        return (await this.client.call({ to, data, gas, blockNumber: this.block })).data ?? "0x";
      } catch (error) {
        if (isRefusal(error)) return null;
        throw error;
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

const isOpen = (answer: Answer<unknown> | null | undefined) => !answer || (!answer.ok && answer.ranOut === true);

/** An answer that doesn't have the expected form counts as a refusal without a reason. */
function decoded<T>(decode: (data: Hex) => T, data: Hex): Answer<T> {
  try {
    return { ok: true, value: decode(data) };
  } catch {
    return { ok: false, reason: "0x" };
  }
}

/** Splits questions, in their order, into groups that fit into a request and need at most `most` gas. */
function inGroups<Q extends { readonly gas: number; readonly data: Hex }>(calls: readonly Q[], most: number): Q[][] {
  const groups: Q[][] = [];
  let gas = 0;
  let bytes = 0;
  for (const call of calls) {
    const size = call.data.length / 2;
    const last = groups.at(-1);
    if (last && last.length < MAX_CALLS && gas + call.gas <= most && bytes + size <= MAX_BYTES) {
      last.push(call);
      gas += call.gas;
      bytes += size;
    } else {
      groups.push([call]);
      gas = call.gas;
      bytes = size;
    }
  }
  return groups;
}
