import { isRefusal } from "@kireal/chain/clients";
import type { Address, Hex, MathCall, Value } from "@kireal/engine";
import { mathAbi, reportsAbi } from "@kireal/engine/abi";
import { type Abi, decodeFunctionResult, encodeFunctionData, type PublicClient } from "viem";

// Questions for Kireal's contracts that need no wallet. This brings viem along, so pages only load it when somebody
// needs an answer: await import("@/lib/chain").
export { createRpc } from "@kireal/chain/clients";

/** What a contract returns. An address without a contract returns nothing at all. */
async function read(client: PublicClient, to: Address, data: Hex): Promise<Hex> {
  const { data: answer } = await client.call({ to, data });
  if (!answer) throw new Error(`There's no contract at ${to}`);
  return answer;
}

/** Runs one function of KirealMath on the chain. Null means that it refuses these inputs. */
export async function askMath(
  client: PublicClient,
  math: Address,
  { name, inputs }: Pick<MathCall, "name" | "inputs">,
  values: readonly Value[],
): Promise<bigint[] | null> {
  // The name comes from the same list as the contract's functions, which TypeScript can't know.
  const question = { abi: mathAbi as Abi, functionName: name };
  const isShort = (i: number) => inputs[i]?.type.endsWith("24");
  const args = values.map((value, i) => (typeof value === "bigint" && isShort(i) ? Number(value) : value));
  try {
    const data = await read(client, math, encodeFunctionData({ ...question, args }));
    const answer = decodeFunctionResult({ ...question, data }) as bigint | number | readonly (bigint | number)[];
    return [answer].flat().map((value) => BigInt(value as bigint | number));
  } catch (error) {
    if (isRefusal(error)) return null;
    throw error;
  }
}

export interface FirstAnchor {
  readonly by: Address;
  /** Unix seconds. */
  readonly at: number;
}
/** Who put a report on the chain first. Null if nobody has. */
export async function firstAnchor(client: PublicClient, reports: Address, hash: Hex): Promise<FirstAnchor | null> {
  const question = { abi: reportsAbi, functionName: "firstAnchor" } as const;
  const data = await read(client, reports, encodeFunctionData({ ...question, args: [hash] }));
  const [by, at] = decodeFunctionResult({ ...question, data });
  return at === 0n ? null : { by: by.toLowerCase() as Address, at: Number(at) };
}
