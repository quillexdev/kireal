import { type ChainConfig, quoteTokens } from "@kireal/chain";
import { chainCursors, type Database, locks, v4Pools } from "@kireal/db";
import type { Address } from "@kireal/engine";
import { and, eq, inArray, or, sql } from "drizzle-orm";
import type { Known, ReportRequest } from "./pipeline.ts";

/** An index that is at most this many blocks behind is complete for a reader. On mainnet these are two minutes. */
const NEARLY = 1_200n;

/** What the indexer has written down about a token. `contract` is null while KirealLocks doesn't exist. */
export async function readKnown(
  db: Database,
  { uniswap }: ChainConfig,
  contract: Address | null,
  { token, quote }: ReportRequest,
  block: bigint,
): Promise<Known> {
  const others = [...quoteTokens(uniswap, quote)];
  const [pools, [ids], [cursor]] = await Promise.all([
    db
      .select({
        id: v4Pools.id,
        currency0: v4Pools.currency0,
        currency1: v4Pools.currency1,
        fee: v4Pools.fee,
        tickSpacing: v4Pools.tickSpacing,
        hooks: v4Pools.hooks,
      })
      .from(v4Pools)
      .where(
        or(
          and(eq(v4Pools.currency0, token), inArray(v4Pools.currency1, others)),
          and(eq(v4Pools.currency1, token), inArray(v4Pools.currency0, others)),
        ),
      ),
    // In one statement, because the indexer may replace rows between two of them.
    db
      .select({
        next: sql<string>`coalesce(max(${locks.id}), 0) + 1`,
        own: sql<string[]>`coalesce(array_agg(${locks.id}::text) filter (where ${locks.token} = ${token}), '{}')`,
      })
      .from(locks),
    db.select().from(chainCursors).where(eq(chainCursors.stream, "v4-pools")),
  ]);
  return {
    v4Pools: pools,
    locks: contract && ids ? { contract, ids: ids.own.map(BigInt), next: BigInt(ids.next) } : null,
    percent: cursor ? percentRead(cursor.firstBlock, cursor.headBlock, block) : 0,
  };
}

/** How much of the chain's history has been searched for pools. It only says 100 if nothing is missing. */
export function percentRead(first: bigint, read: bigint, head: bigint): number {
  if (head - read <= NEARLY) return 100;
  if (read <= first) return 0;
  return Math.min(99, Number(((read - first) * 100n) / (head - first)));
}
