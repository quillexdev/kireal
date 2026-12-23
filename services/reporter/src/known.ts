import { type ChainConfig, quoteTokens } from "@kireal/chain";
import { chainCursors, type Database, locks, v4Pools } from "@kireal/db";
import type { Address } from "@kireal/engine";
import { percentRead } from "@kireal/service-shared/progress";
import { and, eq, inArray, or, sql } from "drizzle-orm";
import type { Known, ReportRequest } from "./pipeline.ts";

/** What the indexer has written down about a token. `contract` is null while KirealLocks doesn't exist. */
export async function readKnown(
  db: Database,
  { uniswap }: ChainConfig,
  contract: Address | null,
  { token, quote }: ReportRequest,
  block: bigint,
): Promise<Known> {
  const others = [...quoteTokens(uniswap, quote)];
  // The indexer writes all the time. Everything here has to be from the same moment, or a pool could be missing that the
  // cursor already counts as read.
  const [pools, lockIds, cursor] = await db.transaction(
    async (tx) => {
      const found = await tx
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
        )
        // The oldest pools count first (docs/16, D-42).
        .orderBy(v4Pools.blockNumber, v4Pools.id);
      const [ids] = await tx
        .select({
          next: sql<string>`coalesce(max(${locks.id}), 0) + 1`,
          own: sql<string[]>`coalesce(array_agg(${locks.id}::text) filter (where ${locks.token} = ${token}), '{}')`,
        })
        .from(locks);
      const [row] = await tx.select().from(chainCursors).where(eq(chainCursors.stream, "v4-pools"));
      return [found, ids, row] as const;
    },
    { isolationLevel: "repeatable read", accessMode: "read only" },
  );
  return {
    v4Pools: pools,
    locks: contract && lockIds ? { contract, ids: lockIds.own.map(BigInt), next: BigInt(lockIds.next) } : null,
    indexedTo: cursor?.headBlock ?? null,
    percent: cursor ? percentRead(cursor.firstBlock, cursor.headBlock, block) : 0,
  };
}
