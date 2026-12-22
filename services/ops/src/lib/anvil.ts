import { type Address, createPublicClient, type Hex, http, type PublicClient } from "viem";
import { z } from "zod";
import type { OpsContext } from "../context.ts";

export interface PrivateChain {
  readonly client: PublicClient;
  /** Calls that only anvil knows. */
  control<T = unknown>(method: string, params?: readonly unknown[]): Promise<T>;
  /** Sends ETH to `to` as somebody outside Kireal would. */
  pay(to: Address, value: bigint): Promise<Hex>;
}

/** Direct access to the private chain. It only exists in the rehearsal environment, and it proves that it's anvil. */
export async function privateChain({ env, chain }: Pick<OpsContext, "env" | "chain">): Promise<PrivateChain> {
  if (env.APP_ENV !== "rehearsal") throw new Error("Only the rehearsal environment has a private chain");
  const url = z.url().parse(process.env.ANVIL_URL);
  const client = createPublicClient({ transport: http(url, { retryCount: 0 }), cacheTime: 0 });
  const control = <T>(method: string, params: readonly unknown[] = []) =>
    client.request({ method, params } as never) as Promise<T>;
  const version = await control<string>("web3_clientVersion");
  if (!version.startsWith("anvil/") || (await client.getChainId()) !== chain.chainId) {
    throw new Error("ANVIL_URL isn't the private chain");
  }
  return {
    client,
    control,
    async pay(to, value) {
      const [from] = await control<Address[]>("eth_accounts");
      const hash = await control<Hex>("eth_sendTransaction", [{ from, to, value: `0x${value.toString(16)}` }]);
      await client.waitForTransactionReceipt({ hash, pollingInterval: 250, timeout: 30_000 });
      return hash;
    },
  };
}
