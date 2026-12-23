import {
  BaseError,
  BlockNotFoundError,
  createPublicClient,
  createTransport,
  type EIP1193RequestFn,
  HttpRequestError,
  http,
  isHex,
  type PublicClient,
  ResponseBodyTooLargeError,
  RpcRequestError,
  TimeoutError,
  type Transport,
} from "viem";

/** docs/06 section 6: no call to an RPC may take longer than this. */
export const RPC_TIMEOUT_MS = 8_000;
const FIRST_REST_MS = 5_000;
const LONGEST_REST_MS = 120_000;
const ROUNDS = 2;
const BETWEEN_ROUNDS_MS = 300;

export function httpTransport(url: string, retryCount = 1): Transport {
  return http(url, { timeout: RPC_TIMEOUT_MS, retryCount, retryDelay: 250 });
}

function rpcError(error: unknown): RpcRequestError | null {
  const found = error instanceof BaseError ? error.walk((e) => e instanceof RpcRequestError) : error;
  return found instanceof RpcRequestError ? found : null;
}

/** Whether a node said that the call itself failed. Every other error is about the node or the network. */
export function isRefusal(error: unknown): boolean {
  const cause = rpcError(error);
  if (!cause) return false;
  // Nodes use this code for nothing else, and then the words are the contract's own.
  if (cause.code === 3) return true;
  // Anvil, which is the chain of the rehearsal, only names what has ended the call.
  if (cause.details.startsWith("EVM error ")) return true;
  // They use the other codes also when they don't have the state of this block.
  if (/state|trie|header|block|archive|pruned|too many|limit exceeded/i.test(cause.details)) return false;
  return /revert|out ?of ?gas|gas uint64|invalid ?(fe)?(opcode|jump)|stack/i.test(cause.details);
}

/** Whether a node didn't answer, or didn't have what was asked for. It says nothing about the chain. */
export function isNodeTrouble(error: unknown): boolean {
  if (rpcError(error)) return true;
  if (!(error instanceof BaseError)) return false;
  const kinds = [BlockNotFoundError, HttpRequestError, TimeoutError, ResponseBodyTooLargeError];
  return error.walk((e) => kinds.some((kind) => e instanceof kind)) !== null;
}

/** Whether a node that did answer is too busy, or only stands in for one that is down. */
function isBusy({ code, status, details }: RpcRequestError): boolean {
  if (/too many req|rate.?limit/i.test(details)) return true;
  return [code, status].some((n) => n === 429 || n === 502 || n === 503 || n === 504);
}

type Ask = (args: { method: string; params?: unknown }) => Promise<unknown>;

/**
 * A node says null about a block that it doesn't have yet, and some answer as if no events had happened there. Another
 * one may have it, so here both are failures. Whoever is asked for events first has to show the last one of their blocks.
 */
function sureOfBlocks(ask: Ask): Ask {
  const getBlock = async (params: readonly unknown[]) => {
    const block = await ask({ method: "eth_getBlockByNumber", params });
    const [number] = params;
    if (!block) throw new BlockNotFoundError(isHex(number) ? { blockNumber: BigInt(number) } : {});
    return block;
  };
  return async (args) => {
    const params = (args.params ?? []) as readonly unknown[];
    if (args.method === "eth_getBlockByNumber") return getBlock(params);
    if (args.method === "eth_getLogs") {
      const { toBlock } = params[0] as { readonly toBlock?: unknown };
      if (isHex(toBlock)) await getBlock([toBlock, false]);
    }
    return ask(args);
  };
}

/**
 * One source made of several URLs. A call that fails goes to the next URL with the same parameters, so a report stays at
 * its block. A URL that is down or busy comes last for a while. Otherwise each call would first wait for it in vain.
 */
function failover(urls: readonly string[]): Transport {
  return (options) => {
    const endpoints = urls.map((url) => ({
      ask: sureOfBlocks(httpTransport(url, 0)(options).request as Ask),
      failures: 0,
      restUntil: 0,
    }));
    const request: Ask = async (args) => {
      let last: unknown;
      for (let round = 0; round < ROUNDS; round++) {
        if (round > 0) await new Promise((done) => setTimeout(done, BETWEEN_ROUNDS_MS));
        const now = Date.now();
        const resting = endpoints.filter((e) => e.restUntil > now);
        for (const endpoint of [...endpoints.filter((e) => e.restUntil <= now), ...resting]) {
          const { failures } = endpoint;
          try {
            const answer = await endpoint.ask(args);
            endpoint.failures = 0;
            endpoint.restUntil = 0;
            return answer;
          } catch (error) {
            // Every node would give this answer.
            if (isRefusal(error)) throw error;
            last = error;
            const cause = rpcError(error);
            // A node that only lacks this block, or its state, is still good for other questions.
            if (error instanceof BlockNotFoundError || (cause && !isBusy(cause))) continue;
            // Another call that was on its way at the same time has already counted this failure.
            if (endpoint.failures !== failures) continue;
            endpoint.restUntil = Date.now() + Math.min(LONGEST_REST_MS, FIRST_REST_MS * 2 ** endpoint.failures++);
          }
        }
      }
      throw last;
    };
    return createTransport({
      key: "failover",
      name: "Failover",
      type: "failover",
      retryCount: 0,
      request: request as EIP1193RequestFn,
    });
  };
}

export function createRpc(urls: readonly string[]): PublicClient {
  if (urls.length === 0) throw new Error("An RPC needs at least one URL");
  return createPublicClient({
    transport: failover(urls),
    // Blocks come every 100 ms, so an answer from a cache would already be old.
    cacheTime: 0,
    // Otherwise a contract could make this server fetch any address it likes (EIP-3668).
    ccipRead: false,
  });
}
