import { KNOWN_FEES, type LogReader, readBlock, v3FactoryAbi } from "@kireal/chain";
import type { Address } from "@kireal/engine";
import type { Alarms } from "@kireal/service-shared/alarms";
import type { Log } from "@kireal/service-shared/log";
import { sleep } from "@kireal/service-shared/shutdown";
import { getAbiItem, type PublicClient } from "viem";

const DAY_MS = 86_400_000;
const AGAIN_MS = 5 * 60_000;
const events = [getAbiItem({ abi: v3FactoryAbi, name: "FeeAmountEnabled" })] as const;

export interface FeeTierOptions {
  readonly client: PublicClient;
  readonly reader: LogReader;
  readonly factory: Address;
  readonly signal: AbortSignal;
}

/** Finds the fee tiers that Uniswap enabled on this chain and that no report asks for. It only reads new blocks. */
export function unknownFees({ client, reader, factory, signal }: FeeTierOptions): () => Promise<number[]> {
  const unknown = new Set<number>();
  let next = 0n;
  return async () => {
    const { number: safe } = await readBlock(client, "safe");
    for (const { args } of await reader.readAll({ address: factory, events }, next, safe, signal)) {
      if (!(KNOWN_FEES as readonly number[]).includes(args.fee)) unknown.add(args.fee);
    }
    if (safe >= next) next = safe + 1n;
    return [...unknown].sort((a, b) => a - b);
  };
}

/** Pools in an unknown tier would be missing from every report, so this looks for one every day. */
export async function watchFeeTiers(options: FeeTierOptions, alarms: Alarms, log: Log): Promise<void> {
  const { signal } = options;
  const look = unknownFees(options);
  while (!signal.aborted) {
    const fees = await look().catch((err) => {
      if (!signal.aborted) log.warn({ err }, "couldn't look for new fee tiers");
      return null;
    });
    if (fees !== null && fees.length > 0) await alarms.raise("NEW_FEE_TIER", { fees: fees.join(" ") });
    await sleep(fees === null ? AGAIN_MS : DAY_MS, signal);
  }
}
