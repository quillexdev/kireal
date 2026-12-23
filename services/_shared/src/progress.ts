import { readBlock } from "@kireal/chain";
import type { PublicClient } from "viem";

/** An index that is at most this many blocks behind is complete for a reader. On mainnet these are two minutes. */
const NEARLY = 1_200n;

/** How much of the chain's history has been searched for pools. It only says 100 if nothing is missing. */
export function percentRead(first: bigint, read: bigint, head: bigint): number {
  if (head - read <= NEARLY) return 100;
  if (read <= first) return 0;
  return Math.min(99, Number(((read - first) * 100n) / (head - first)));
}

/** What the indexer has to read, by the names in chain_cursors. Before Kireal's contracts exist, only pools matter. */
export const wantedStreams = (contractsReady: boolean): readonly string[] =>
  contractsReady ? ["v4-pools", "locks", "reports"] : ["v4-pools"];

/** How long ago an index last got further. It grows if nobody writes it any more, and also if its node stands still. */
export const secondsIdle = ({ updatedAt }: { readonly updatedAt: Date }): number =>
  (Date.now() - updatedAt.getTime()) / 1000;

/**
 * How late the last block of an index is. The node can be late itself, so the clock counts, and the time of its newest
 * block only if that is later. This happens on the private chain, where time can jump ahead.
 */
export async function secondsBehind(
  client: PublicClient,
  { headBlock }: { readonly headBlock: bigint },
  newest: { readonly number: bigint; readonly time: number },
): Promise<number> {
  // The indexer's node can be a little ahead of this one, which then doesn't have that block yet.
  const isNewest = headBlock >= newest.number;
  const last = isNewest ? newest.time : Number((await readBlock(client, headBlock)).timestamp);
  return Math.max(newest.time, Date.now() / 1000) - last;
}
