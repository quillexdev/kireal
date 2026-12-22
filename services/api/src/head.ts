import { readBlock } from "@kireal/chain";
import type { PublicClient } from "viem";
import { memo } from "./memo.ts";

export interface Head {
  readonly number: bigint;
  /** Unix seconds. Vesting follows the time of the chain, not that of this computer. */
  readonly time: number;
  /** False if the node doesn't answer, and this continues from the last block that it gave. */
  readonly fresh: boolean;
}
export type HeadReader = () => Promise<Head>;

const PATIENCE_MS = 3_000;

/** The newest block, at most two seconds old. */
export function headReader(client: PublicClient, now: () => number = Date.now): HeadReader {
  let last: { readonly number: bigint; readonly time: number; readonly at: number } | null = null;
  return memo({ ttlMs: 2_000, now }, async () => {
    const reading = readBlock(client, "latest").then(({ number, timestamp }) => {
      last = { number, time: Number(timestamp), at: now() };
      return { number, time: last.time, fresh: true };
    });
    const known = last;
    if (!known) return reading;
    const continued = { number: known.number, time: known.time + Math.floor((now() - known.at) / 1000), fresh: false };
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<Head>((done) => {
      timer = setTimeout(done, PATIENCE_MS, continued);
    });
    return Promise.race([reading.catch(() => continued), late]).finally(() => clearTimeout(timer));
  });
}
