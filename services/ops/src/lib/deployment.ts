import { readFileSync } from "node:fs";
import type { Hex } from "@kireal/engine";
import { z } from "zod";
import type { OpsContext } from "../context.ts";

/**
 * The transaction that created the last of the three contracts, if this container has sent it. Foundry writes that
 * down. A new container only knows it from an earlier one.
 */
export function deploymentTx({ chain, env }: OpsContext): Hex | null {
  try {
    const file = `${env.CONTRACTS_DIR}/broadcast/Deploy.s.sol/${chain.chainId}/run-latest.json`;
    const { transactions } = z
      .object({ transactions: z.array(z.object({ hash: z.string().regex(/^0x[0-9a-f]{64}$/) })) })
      .parse(JSON.parse(readFileSync(file, "utf8")));
    return (transactions.at(-1)?.hash as Hex | undefined) ?? null;
  } catch {
    return null;
  }
}
