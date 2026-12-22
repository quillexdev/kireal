import {
  type ChainConfig,
  hasQuoteAsset,
  hookChangesSwaps,
  type LogReader,
  type Logs,
  poolManagerAbi,
  v4PoolId,
} from "@kireal/chain";
import { type Queries, v4Pools } from "@kireal/db";
import type { Address, Hex } from "@kireal/engine";
import { and, gte, lte, sql } from "drizzle-orm";
import { chunks, eventStream, type Range, type Stream } from "./stream.ts";

/** Every v4 pool in which something can be sold for ETH, WETH or USDG. PoolManager itself has no list of pools. */
export function v4PoolStream(config: ChainConfig, reader: LogReader): Stream {
  const { uniswap, poolManagerBlock } = config;
  return eventStream({
    name: "v4-pools",
    query: { address: uniswap.poolManager, events: poolManagerAbi },
    firstBlock: poolManagerBlock,
    reader,
    replace: (tx, range, logs) => replacePools(tx, range, poolRows(logs, config)),
  });
}

const lower = <T extends Address | Hex>(value: T) => value.toLowerCase() as T;

export function poolRows(logs: Logs<typeof poolManagerAbi>, { uniswap }: ChainConfig): (typeof v4Pools.$inferInsert)[] {
  return logs.flatMap(({ args, blockNumber }) => {
    const key = {
      currency0: lower(args.currency0),
      currency1: lower(args.currency1),
      fee: args.fee,
      tickSpacing: args.tickSpacing,
      hooks: lower(args.hooks),
    };
    if (v4PoolId(key) !== args.id) throw new Error(`Pool ${args.id} doesn't match its own key`);
    if (!hasQuoteAsset(key, uniswap)) return [];
    return [{ id: args.id, ...key, swapHook: hookChangesSwaps(key.hooks), blockNumber }];
  });
}

async function replacePools(tx: Queries, { from, to }: Range, rows: (typeof v4Pools.$inferInsert)[]): Promise<void> {
  const block = v4Pools.blockNumber;
  await tx.delete(v4Pools).where(and(gte(block, from), to === null ? undefined : lte(block, to)));
  // The same pool can still be there with a later block, if the chain replaced the blocks in between.
  for (const part of chunks(rows, 2_000)) {
    await tx
      .insert(v4Pools)
      .values(part)
      .onConflictDoUpdate({ target: v4Pools.id, set: { blockNumber: sql`excluded.block_number` } });
  }
}
