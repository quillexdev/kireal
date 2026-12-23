import {
  type Again,
  type AgainProgress,
  createRpc,
  MAINNET,
  NodeProblem,
  type NodeProblemCode,
  type PublishedInputs,
  readAgain,
  type UniswapContracts,
} from "@kireal/chain";
import { KirealError } from "@kireal/engine";
import { getJson, type Lock, type Page, paths } from "@/lib/api";
import { site } from "@/lib/site";

// Reads the inputs of a report again from a node. It has a worker of its own, so that it can be stopped at any time, and
// so that the code for the chain is only loaded when somebody asks for it.

export interface InputsQuestion extends PublishedInputs {
  readonly node: string;
  /** Uniswap's contracts, as Kireal's API lists them. Those of Robinhood Chain are a part of this code. */
  readonly uniswap: Readonly<Record<string, string | null>> | null;
}
export type NodeTrouble = NodeProblemCode | "NO_WEBSITES";
export type InputsAnswer =
  | ({ readonly at: "running" } & AgainProgress)
  | { readonly at: "done"; readonly again: Again }
  | { readonly at: "trouble"; readonly code: NodeTrouble; readonly said: string | null }
  /** It isn't about the node. The report's own list of v4 pools can be wrong, or this code. */
  | { readonly at: "failed"; readonly isList: boolean };

/** The IDs of a token's locks. The contract itself shows if the list isn't complete. */
async function listLocks(token: string): Promise<bigint[]> {
  const ids: bigint[] = [];
  let cursor: string | null = null;
  do {
    const page: Page<Lock> = await getJson<Page<Lock>>(paths.locks({ token, limit: 100, cursor }));
    ids.push(...page.items.map(({ id }) => BigInt(id)));
    cursor = page.nextCursor;
  } while (cursor !== null);
  return ids;
}

/** A browser hides why it couldn't read an answer, but it still tells whether there was anybody at this address. */
async function whyNoAnswer(node: string): Promise<NodeTrouble> {
  const reaches = (init: RequestInit) =>
    fetch(node, { ...init, signal: AbortSignal.timeout(5_000) }).then(
      () => true,
      () => false,
    );
  if (await reaches({ method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" })) {
    return "NO_ANSWER";
  }
  return (await reaches({ mode: "no-cors" })) ? "NO_WEBSITES" : "NO_ANSWER";
}

const scope = self as unknown as {
  onmessage: ((event: MessageEvent<InputsQuestion>) => void) | null;
  postMessage(message: InputsAnswer): void;
};
scope.onmessage = async ({ data: { node, uniswap, ...published } }) => {
  try {
    const again = await readAgain(createRpc([node]), published, {
      uniswap: site.chainId === MAINNET.chainId ? MAINNET.uniswap : (uniswap as unknown as UniswapContracts),
      locks: site.contracts.locks,
      listLocks,
      onProgress: (progress) => scope.postMessage({ at: "running", ...progress }),
    });
    scope.postMessage({ at: "done", again });
  } catch (error) {
    if (!(error instanceof NodeProblem)) {
      return scope.postMessage({ at: "failed", isList: error instanceof KirealError && error.code === "BAD_POOLS" });
    }
    const { code, said } = error;
    const isSilent = code === "NO_ANSWER" && said === null;
    scope.postMessage({ at: "trouble", code: isSilent ? await whyNoAnswer(node) : code, said });
  }
};
