import type { LogReader, Logs } from "@kireal/chain";
import { anchors, type Queries } from "@kireal/db";
import type { Address, Hex } from "@kireal/engine";
import { reportsAbi } from "@kireal/engine/abi";
import { and, gte, lte, sql } from "drizzle-orm";
import type { AbiEvent } from "viem";
import type { BlockTimes } from "./block-times.ts";
import { chunks, eventStream, type Range, type Stream } from "./stream.ts";

const events = reportsAbi.filter((item) => item.type === "event") as Extract<(typeof reportsAbi)[number], AbiEvent>[];

export function anchorStream(address: Address, firstBlock: bigint, reader: LogReader, times: BlockTimes): Stream {
  return eventStream({
    name: "reports",
    query: { address, events },
    firstBlock,
    reader,
    replace: async (tx, range, logs) => replaceAnchors(tx, range, logs, await times(logs)),
  });
}

async function replaceAnchors(
  tx: Queries,
  { from, to }: Range,
  logs: Logs<typeof events>,
  times: ReadonlyMap<Hex, Date>,
): Promise<void> {
  const block = anchors.blockNumber;
  await tx.delete(anchors).where(and(gte(block, from), to === null ? undefined : lte(block, to)));
  const rows = logs.map((log) => ({
    txHash: log.transactionHash,
    logIndex: log.logIndex,
    reportHash: log.args.reportHash,
    token: log.args.token.toLowerCase() as Address,
    byAddress: log.args.by.toLowerCase() as Address,
    l2Block: log.args.l2Block,
    first: log.args.first,
    blockNumber: log.blockNumber,
    blockTime: times.get(log.blockHash) as Date,
  }));
  // A transaction can end up in another block. Its row may then still be here, with a block outside this range.
  for (const part of chunks(rows, 2_000)) {
    await tx
      .insert(anchors)
      .values(part)
      .onConflictDoUpdate({
        target: [anchors.txHash, anchors.logIndex],
        set: {
          reportHash: sql`excluded.report_hash`,
          token: sql`excluded.token`,
          byAddress: sql`excluded.by_address`,
          l2Block: sql`excluded.l2_block`,
          first: sql`excluded.first`,
          blockNumber: sql`excluded.block_number`,
          blockTime: sql`excluded.block_time`,
        },
      });
  }
}
