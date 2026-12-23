import { toHex } from "viem";
import type { OpsContext } from "../context.ts";
import { privateChain } from "./anvil.ts";

/** The chain's time. Only the private chain lets it jump, or lets a transaction land in a block with a chosen time. */
export interface Clock {
  now(): Promise<bigint>;
  /** Null on a real network. `run` must send exactly one transaction, with its gas given. */
  readonly at: (<T>(timestamp: bigint, run: () => Promise<T>) => Promise<T>) | null;
  /** Null on a real network, where one has to wait. */
  readonly skip: ((seconds: bigint) => Promise<void>) | null;
}

export async function chainClock(context: OpsContext): Promise<Clock> {
  const { client, env } = context;
  const now = async () => (await client.getBlock({ blockTag: "latest" })).timestamp;
  if (env.APP_ENV !== "rehearsal") return { now, at: null, skip: null };
  const { control } = await privateChain(context);
  return {
    now,
    async at(timestamp, run) {
      // Without blocks every second, the next block is the one with this transaction.
      await control("evm_setAutomine", [true]);
      try {
        await control("evm_setNextBlockTimestamp", [toHex(timestamp)]);
        return await run();
      } finally {
        await control("evm_setIntervalMining", [1]);
      }
    },
    async skip(seconds) {
      await control("evm_increaseTime", [toHex(seconds)]);
      await control("evm_mine");
    },
  };
}
