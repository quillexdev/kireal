import {
  BaseError,
  createPublicClient,
  createTransport,
  type EIP1193RequestFn,
  HttpRequestError,
  http,
  type PublicClient,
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
  // Nodes use the same code when they don't have the state of this block.
  if (!cause || /state|trie|header|block|archive|pruned|too many|limit exceeded/i.test(cause.details)) return false;
  return cause.code === 3 || /revert|out of gas|gas uint64|invalid (opcode|jump)|stack/i.test(cause.details);
}

/** Whether a node didn't answer, or didn't have what was asked for. It says nothing about the chain. */
export function isNodeTrouble(error: unknown): boolean {
  if (rpcError(error)) return true;
  if (!(error instanceof BaseError)) return false;
  return error.walk((e) => e instanceof HttpRequestError || e instanceof TimeoutError) !== null;
}

/**
 * One source made of several URLs. A call that fails goes to the next URL with the same parameters, so a report stays at
 * its block. A URL that is down or busy comes last for a while. Otherwise each call would first wait for it in vain.
 */
function failover(urls: readonly string[]): Transport {
  return (options) => {
    const endpoints = urls.map((url) => ({
      request: httpTransport(url, 0)(options).request,
      failures: 0,
      restUntil: 0,
    }));
    const request = async (args: { method: string; params?: unknown }): Promise<unknown> => {
      let last: unknown;
      for (let round = 0; round < ROUNDS; round++) {
        if (round > 0) await new Promise((done) => setTimeout(done, BETWEEN_ROUNDS_MS));
        const now = Date.now();
        const resting = endpoints.filter((e) => e.restUntil > now);
        for (const endpoint of [...endpoints.filter((e) => e.restUntil <= now), ...resting]) {
          try {
            const answer = await endpoint.request(args as Parameters<EIP1193RequestFn>[0]);
            endpoint.failures = 0;
            endpoint.restUntil = 0;
            return answer;
          } catch (error) {
            // Every node would give this answer.
            if (isRefusal(error)) throw error;
            last = error;
            const cause = rpcError(error);
            const works = cause !== null && cause.code !== 429 && !/too many req|rate.?limit/i.test(cause.details);
            // A node that only lacks this block's state is still good for other questions.
            if (works) continue;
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
