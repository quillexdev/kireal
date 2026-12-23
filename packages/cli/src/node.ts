import { type ChainConfig, MAINNET, type NodeProblem, nodeProblem } from "@kireal/chain";
import { type Address, ENGINE_EXIT, type ErrorCode, isEngineCode, KirealError } from "@kireal/engine";
import environments from "../../../deployments/environments.json" with { type: "json" };
import { type Api, EXIT, misused, Stop } from "./common.ts";

export interface Network {
  readonly config: ChainConfig;
  /** Where KirealLocks is, or where it will be. */
  readonly locks: Address;
}

/** The contracts of a chain. Those of Robinhood Chain are built in, so nobody has to believe Kireal's API. */
export async function networkOf(chainId: number, api: Api | null): Promise<Network> {
  if (chainId === MAINNET.chainId) return { config: MAINNET, locks: environments.production.locks as Address };
  if (!api) {
    throw misused(
      `This node is on chain ${chainId}. The contracts of Robinhood Chain (${MAINNET.chainId}) are built in. For another chain, add --api <url> of a Kireal that runs there`,
    );
  }
  const { chainId: theirs, uniswap, contracts } = await api.config();
  if (theirs !== chainId) throw misused(`${api.url} is about chain ${theirs}, not about chain ${chainId}`);
  return { config: { chainId, uniswap, poolManagerBlock: 0n }, locks: contracts.locks };
}

/** What is wrong with a node, and what to do about it. */
export function nodeText({ code, said }: NodeProblem): string {
  switch (code) {
    case "OTHER_CHAIN":
      return `This node is on another chain, with the ID ${said}.`;
    case "FORGOTTEN":
      return "This node doesn't keep blocks this old. Use the address of an archive node.";
    case "BEHIND":
      return `This node hasn't got that far. Its newest block is ${said}.`;
    case "OTHER_BLOCK":
      return "This node has another block with the same number.";
    case "BUSY":
      return "This node takes no more requests for now. Try again later, or use another one.";
    case "CLOSED":
      return "This node doesn't answer without a key.";
    case "NO_ANSWER":
      return said ? `This node couldn't answer. It said: ${said}` : "There's no answer from a node at this address.";
    case "BROKEN":
      return "This node's answers are incomplete, or they don't fit together. Use another one.";
  }
}

const NO_TOKEN = "There's no token at this address.";
const TOO_LARGE = "This token's pools are too large to read in one go.";
const SENTENCES: Partial<Record<ErrorCode, string>> = {
  TOKEN_NOT_FOUND: NO_TOKEN,
  NOT_ERC20: NO_TOKEN,
  BAD_DECIMALS: "This token reports an unusual number of decimals, so it can't be read.",
  BAD_SUPPLY: "This token reports an unusual supply, so it can't be read.",
  NO_POOLS: "There's no Uniswap v3 or v4 pool that buys this token for this asset, so there's nothing to measure.",
  NOTHING_SELLABLE: "Every token is burned, locked or already in the pools.",
  TOO_MANY_TICKS: TOO_LARGE,
};
export const codeText = (code: ErrorCode) => SENTENCES[code] ?? `${code}.`;

/** Why there's no pool to sell a token in. That doesn't always mean that there is none. */
function noPools({ quote, refused, v2Pair }: KirealError["detail"]): string {
  let why = `There's no Uniswap v3 or v4 pool that buys this token for ${quote}, so there's nothing to measure.`;
  if (refused === 1) why = `The one pool that buys this token for ${quote} has a hook that refused every sale.`;
  else if (refused) why = `The ${refused} pools that buy this token for ${quote} have hooks that refused every sale.`;
  return v2Pair ? `${why}\nThe token has a Uniswap v2 pair, ${v2Pair}. Reports cover v3 and v4 pools only.` : why;
}

/** The end of a command that got this error from a node, or from what the node said. */
export function explained(error: unknown): unknown {
  const problem = nodeProblem(error);
  if (problem) return new Stop(nodeText(problem), EXIT.unavailable, error);
  if (!(error instanceof KirealError)) return error;
  const { code, detail } = error;
  const text = code === "NO_POOLS" ? noPools(detail) : codeText(code);
  return new Stop(text, isEngineCode(code) ? ENGINE_EXIT[code] : EXIT.different, error);
}
