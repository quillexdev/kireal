import { createPublicClient, fallback, http, type PublicClient, type Transport } from "viem";

/** docs/06 section 6: no call to an RPC may take longer than this. */
export const RPC_TIMEOUT_MS = 8_000;

export function httpTransport(url: string, retryCount = 1): Transport {
  return http(url, { timeout: RPC_TIMEOUT_MS, retryCount, retryDelay: 250 });
}

/**
 * One source made of several URLs. A failed call goes to the next URL with the same parameters, so a report stays at
 * its block. The order is fixed: ranking by speed would mix sources in ways that are hard to follow.
 */
export function createRpc(urls: readonly string[]): PublicClient {
  if (urls.length === 0) throw new Error("An RPC needs at least one URL");
  return createPublicClient({
    transport: fallback(
      urls.map((url) => httpTransport(url)),
      { rank: false, retryCount: 1, retryDelay: 500 },
    ),
    // Blocks come every 100 ms, so an answer from a cache would already be old.
    cacheTime: 0,
    // Otherwise a contract could make this server fetch any address it likes (EIP-3668).
    ccipRead: false,
  });
}
