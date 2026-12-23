import { CALL_GAS, erc20Abi, isRefusal, limitedCallAbi, type RequestBudget } from "@kireal/chain";
import type { Address } from "@kireal/engine";
import { decodeFunctionResult, encodeFunctionData, type Hex } from "viem";
import type { OpsContext } from "../context.ts";

// What a token does with its gas is up to whoever made it. Each one has a limit of its own, and so many are asked at
// once that all of them can use theirs up.

/** Nearly every token needs less than this. */
const USUAL = { gas: 180_000, atOnce: 250 };
/** docs/06 section 6: no token ever gets more than this. */
const MOST = { gas: 5_000_000, atOnce: 9 };

/** What a token says that somebody has. Null if it doesn't say that, and "unasked" if there was no request left. */
export type Balance = bigint | null | "unasked";
/** "ran out" is no answer: with more gas, there could be one. */
type Said = bigint | "nothing" | "ran out" | "unasked";

interface Limits {
  readonly block: bigint;
  readonly budget: RequestBudget;
  /** Once the budget has had so many requests, no token is asked any more. Strangers decide how many one needs. */
  readonly most?: number;
}

/** What each of these tokens says that `holder` has, at one block. */
export async function balancesOf(
  { chain, client }: Pick<OpsContext, "chain" | "client">,
  holder: Address,
  tokens: readonly Address[],
  { block, budget, most = budget.limit }: Limits,
): Promise<readonly Balance[]> {
  const callData = encodeFunctionData({ abi: erc20Abi, functionName: "balanceOf", args: [holder] });

  /** One request. Null if it failed as a whole, for example because the answers are too long to be passed on. */
  const send = async (some: readonly Address[], gas: number): Promise<Said[] | null> => {
    const args = [some.map((target) => ({ target, gasLimit: BigInt(gas), callData }))] as const;
    const data = encodeFunctionData({ abi: limitedCallAbi, functionName: "multicall", args });
    budget.spend();
    let answer: Hex;
    try {
      ({ data: answer = "0x" } = await client.call({
        to: chain.uniswap.multicall,
        data,
        gas: CALL_GAS,
        blockNumber: block,
      }));
    } catch (error) {
      if (isRefusal(error)) return null;
      throw error;
    }
    const [, results] = decodeFunctionResult({ abi: limitedCallAbi, functionName: "multicall", data: answer });
    if (results.length !== some.length) throw new Error("The multicall left out a token");
    return results.map(({ success, gasUsed, returnData }) => {
      if (success) return balanceIn(returnData);
      // A contract on the way keeps 1/64 of the gas for itself, so one that ran out hasn't used quite everything.
      return Number(gasUsed) >= gas * 0.75 ? "ran out" : "nothing";
    });
  };
  /** If a request fails as a whole, each half of it is asked alone, down to the tokens that make it fail. */
  const askAll = async (some: readonly Address[], gas: number): Promise<Said[]> => {
    if (budget.used >= most) return some.map(() => "unasked");
    const said = await send(some, gas);
    if (said) return said;
    if (some.length === 1) return ["ran out"];
    const half = Math.ceil(some.length / 2);
    return [...(await askAll(some.slice(0, half), gas)), ...(await askAll(some.slice(half), gas))];
  };
  const askInGroups = async (all: readonly Address[], { gas, atOnce }: typeof MOST): Promise<Said[]> => {
    const said: Said[] = [];
    for (let i = 0; i < all.length; i += atOnce) said.push(...(await askAll(all.slice(i, i + atOnce), gas)));
    return said;
  };

  const first = await askInGroups(tokens, USUAL);
  const greedy = tokens.filter((_, i) => first[i] === "ran out");
  const second = await askInGroups(greedy, MOST);
  return first.map((said) => {
    const last = said === "ran out" ? second.shift() : said;
    return typeof last === "bigint" || last === "unasked" ? last : null;
  });
}

function balanceIn(answer: Hex): Said {
  try {
    return decodeFunctionResult({ abi: erc20Abi, functionName: "balanceOf", data: answer });
  } catch {
    return "nothing";
  }
}
