import type { Hex } from "@kireal/engine";
import type { PublicClient } from "viem";

export interface BlockRef {
  readonly number: bigint;
  readonly hash: Hex;
  /** Unix seconds. */
  readonly timestamp: bigint;
}

/** `safe` is the newest block whose data has reached Ethereum. The sequencer can no longer replace it. */
export async function readBlock(client: PublicClient, at: bigint | "latest" | "safe"): Promise<BlockRef> {
  const block =
    typeof at === "bigint" ? await client.getBlock({ blockNumber: at }) : await client.getBlock({ blockTag: at });
  if (block.number === null || block.hash === null) throw new Error("The RPC returned a block that isn't finished");
  return { number: block.number, hash: block.hash, timestamp: block.timestamp };
}
