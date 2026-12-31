import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { type Address, type Hex, MATH_CALLS, type MathCall, type Value } from "@kireal/engine";
import { locksAbi, mathAbi, reportsAbi } from "@kireal/engine/abi";
import {
  type Abi,
  createPublicClient,
  custom,
  decodeFunctionData,
  encodeFunctionResult,
  erc20Abi,
  numberToHex,
  RpcRequestError,
} from "viem";
import { describe, expect, it } from "vitest";
import { askMath, firstAnchor, lockHoldings } from "./chain";

const CONTRACT = `0x${"ab".repeat(20)}` as Address;

/** A node that answers every call with what `work` makes of its data. */
const node = (work: (data: Hex) => Hex) =>
  createPublicClient({
    transport: custom(
      { request: async ({ params }: { params: [{ to: Address; data: Hex }] }) => work(params[0].data) },
      { retryCount: 0 },
    ),
  });
const nodeError = (code: number, message: string) =>
  new RpcRequestError({ body: {}, url: "http://node", error: { code, message } });

const vectors = JSON.parse(
  readFileSync(fileURLToPath(new URL("../../../engine/vectors/functions.json", import.meta.url)), "utf8"),
) as { readonly run: string }[];
const callOf = (name = "") => MATH_CALLS.find((one) => one.name === name) as MathCall;
/** What the engine gets, or null if it refuses. */
const computed = ({ run }: MathCall, values: readonly Value[]) => {
  try {
    return run(values);
  } catch {
    return null;
  }
};

describe("askMath", () => {
  // The engine stands in for the contract, so this shows that no input or output gets lost or mixed up on the way.
  const contract = node((data) => {
    const { functionName, args } = decodeFunctionData({ abi: mathAbi, data });
    const call = callOf(functionName);
    const values = computed(
      call,
      args.map((value): Value => (typeof value === "number" ? BigInt(value) : value)),
    );
    if (values === null) throw nodeError(3, "execution reverted");
    const result = call.outputs.map(({ type }, i) => (type === "int24" ? Number(values[i]) : values[i]));
    return encodeFunctionResult({
      abi: mathAbi,
      functionName,
      result: result.length === 1 ? result[0] : result,
    } as Parameters<typeof encodeFunctionResult>[0]);
  });
  it.each(vectors)("asks the contract for $run", async ({ run }) => {
    const [name, ...args] = run.split(" ");
    const call = callOf(name);
    const values = args.map((text): Value => (text === "true" ? true : text === "false" ? false : BigInt(text)));
    expect(await askMath(contract, CONTRACT, call, values)).toEqual(computed(call, values));
  });

  it("tells a refusal from trouble with the node", async () => {
    const ask = (client: typeof contract) => askMath(client, CONTRACT, callOf("mulDiv"), [1n, 1n, 0n]);
    const fails = (code: number, message: string) =>
      node(() => {
        throw nodeError(code, message);
      });
    expect(await ask(fails(-32_000, "execution reverted: division or modulo by zero"))).toBe(null);
    await expect(ask(fails(-32_603, "Internal error"))).rejects.toThrow();
    await expect(ask(fails(429, "Too Many Requests"))).rejects.toThrow();
    await expect(ask(node(() => "0x"))).rejects.toThrow("There's no contract at");
  });
});

describe("firstAnchor", () => {
  const answers = (by: Address, at: bigint) =>
    node(() => encodeFunctionResult({ abi: reportsAbi, functionName: "firstAnchor", result: [by, at] }));
  const hash = `0x${"12".repeat(32)}` as Hex;

  it("says who was first, or that nobody was", async () => {
    const by = `0x${"cd".repeat(20)}` as Address;
    expect(await firstAnchor(answers(by, 1_800_000_000n), CONTRACT, hash)).toEqual({ by, at: 1_800_000_000 });
    const nobody = `0x${"00".repeat(20)}` as Address;
    expect(await firstAnchor(answers(nobody, 0n), CONTRACT, hash)).toBe(null);
    await expect(
      firstAnchor(
        node(() => "0x"),
        CONTRACT,
        hash,
      ),
    ).rejects.toThrow("There's no contract at");
  });
});

describe("lockHoldings", () => {
  const TOKEN = `0x${"cd".repeat(20)}` as Address;
  /** The name of the function that a call is for, and what it asks with. */
  const questionOf = (abi: Abi, data: Hex) => {
    const { functionName, args = [] } = decodeFunctionData({ abi, data });
    return [functionName, ...args].map((part) => String(part).toLowerCase());
  };
  /** Asks a chain that has a new block for every question. With each of them, the contract owes one token less. */
  const ask = (balanceAt: (block: bigint) => Hex) => {
    let head = 100n;
    const request = async ({ method, params }: { method: string; params: [{ to: Address; data: Hex }, string] }) => {
      head++;
      if (method === "eth_blockNumber") return numberToHex(head);
      const [{ to, data }, at] = params;
      const block = at === "latest" ? head : BigInt(at);
      if (to === TOKEN) {
        expect(questionOf(erc20Abi, data)).toEqual(["balanceof", CONTRACT]);
        return balanceAt(block);
      }
      expect([to, ...questionOf(locksAbi, data)]).toEqual([CONTRACT, "lockedof", TOKEN]);
      return encodeFunctionResult({ abi: locksAbi, functionName: "lockedOf", result: 1_000n - block });
    };
    const client = createPublicClient({ transport: custom({ request }, { retryCount: 0 }) });
    return lockHoldings(client, CONTRACT, TOKEN);
  };
  const tokens = (result: bigint) => encodeFunctionResult({ abi: erc20Abi, functionName: "balanceOf", result });

  it("says what the contract owes and what it has, both after the same block", async () => {
    expect(await ask((block) => tokens(1_000n - block))).toEqual({ owed: 899n, held: 899n });
    expect(await ask(() => tokens(0n))).toEqual({ owed: 899n, held: 0n });
  });

  it("doesn't take a missing answer for an empty contract", async () => {
    await expect(ask(() => "0x")).rejects.toThrow();
  });
});
