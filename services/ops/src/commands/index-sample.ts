import { randomInt } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { LogReader, poolManagerAbi } from "@kireal/chain";
import { v4Pools } from "@kireal/db";
import { poolRows } from "@kireal/indexer/v4-pools";
import { sleep } from "@kireal/service-shared/shutdown";
import { asc, between } from "drizzle-orm";
import type { Command } from "../context.ts";
import { finalBlock } from "../lib/index-contents.ts";

/**
 * index-sample <ranges> <blocks> <url...>: reads random ranges of blocks from providers that the indexer doesn't use,
 * and compares their pools with the index. The places are different in every run.
 */
export const indexSample: Command = async ({ log, life, chain, database }, [ranges, blocks, ...urls]) => {
  const count = Number(ranges);
  const size = Number(blocks);
  if (!(count > 0 && size > 0 && urls.length > 0)) throw new Error("Usage: index-sample <ranges> <blocks> <url...>");
  const end = await finalBlock(database, "v4-pools");
  if (end === null) throw new Error("The index is still empty");
  const first = Number(chain.poolManagerBlock);

  const results = await Promise.all(
    urls.map(async (url) => {
      const reader = new LogReader([url], { startRange: 100n, maxRange: 2_000n, sleep });
      const query = { address: chain.uniswap.poolManager, events: poolManagerAbi };
      let pools = 0;
      const wrong: string[] = [];
      for (let i = 0; i < count; i++) {
        const from = BigInt(randomInt(first, Number(end) - size));
        const to = from + BigInt(size) - 1n;
        const logs = await reader.readAll(query, from, to, life.signal);
        const byId = (a: { id: string }, b: { id: string }) => (a.id < b.id ? -1 : 1);
        const expected = poolRows(logs, chain).sort(byId);
        const kept = (
          await database.db
            .select()
            .from(v4Pools)
            .where(between(v4Pools.blockNumber, from, to))
            .orderBy(asc(v4Pools.id))
        ).sort(byId);
        pools += expected.length;
        if (!isDeepStrictEqual(kept, expected))
          wrong.push(`${from} to ${to}: ${kept.length} kept, ${expected.length} found`);
      }
      const { host } = new URL(url);
      const result = { host, blocks: count * size, pools, wrong };
      log[wrong.length === 0 ? "info" : "error"](result, "compared with another provider");
      return result;
    }),
  );
  return { passed: results.every((r) => r.wrong.length === 0 && r.pools > 0), summary: { before: end, results } };
};
