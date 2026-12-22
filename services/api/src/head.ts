import { readBlock } from "@kireal/chain";
import { memo } from "@kireal/service-shared/memo";
import type { PublicClient } from "viem";
import { within } from "./pace.ts";

export interface Head {
  readonly number: bigint;
  /** Unix seconds. Vesting follows the time of the chain, not that of this computer. */
  readonly time: number;
  /** False if the node doesn't answer, and this continues from the last block that is known. */
  readonly fresh: boolean;
}
export type HeadReader = () => Promise<Head>;
/** A block that was the newest one at a time of this computer, in milliseconds. */
export interface KnownBlock {
  readonly number: bigint;
  readonly time: number;
  readonly at: number;
}

/** The website's server only waits 2.5 seconds for everything together. */
const PATIENCE_MS = 1_000;

/** The newest block, at most two seconds old. `indexed` helps out while the node hasn't answered even once. */
export function headReader(
  client: PublicClient,
  indexed: () => Promise<KnownBlock | null>,
  now: () => number = Date.now,
): HeadReader {
  let last: KnownBlock | null = null;
  /** The node has just kept somebody waiting. Until it answers again, nobody else waits for it. */
  let slow = false;
  return memo({ ttlMs: 2_000, now }, async () => {
    const asked = now();
    const reading = readBlock(client, "latest").then(({ number, timestamp }) => {
      const block = { number, time: Number(timestamp), at: now() };
      // The answer to an old question can come after the one to a newer question.
      if (!last || last.at <= asked) last = block;
      slow = false;
      return { number, time: block.time, fresh: true };
    });
    const fresh = await within(
      slow ? 0 : PATIENCE_MS,
      reading.catch(() => null),
    );
    if (fresh) return fresh;
    slow = true;
    const known = last ?? (await indexed().catch(() => null));
    if (!known) return reading;
    return { number: known.number, time: known.time + Math.floor((now() - known.at) / 1000), fresh: false };
  });
}
