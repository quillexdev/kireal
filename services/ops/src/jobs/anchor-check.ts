import { ask, BlockReader, RequestBudget, readBlock } from "@kireal/chain";
import { anchors, reports } from "@kireal/db";
import type { Hex } from "@kireal/engine";
import { reportsAbi } from "@kireal/engine/abi";
import { and, asc, eq, gt, lt } from "drizzle-orm";
import type { OpsContext } from "../context.ts";
import { finalBlock } from "../lib/index-contents.ts";

/** How many reports are compared at once. */
const PAGE = 5_000;

export interface AnchorCheck {
  readonly reports: number;
  /** The reports that somebody else anchored first, or at another time, than the table says. */
  readonly wrong: readonly Hex[];
}

/**
 * Compares who anchored each of Kireal's reports first with what KirealReports says. The indexer asks the first source
 * once about each block, so nobody would ever notice an anchor that it has left out. Null before the contract exists.
 */
export async function anchorCheck({ client, contracts, database }: OpsContext): Promise<AnchorCheck | null> {
  const next = await finalBlock(database, "reports");
  if (next === null) return null;
  const { timestamp: end } = await readBlock(client, next - 1n);
  const { number } = await readBlock(client, "latest");
  const reader = new BlockReader(client, number, new RequestBudget(Number.POSITIVE_INFINITY));
  const isFirst = and(eq(anchors.reportHash, reports.hash), anchors.first, lt(anchors.blockNumber, next));
  const wrong: Hex[] = [];
  let count = 0;
  for (let after: Hex = "0x"; ; ) {
    const rows = await database.db
      .select({ hash: reports.hash, by: anchors.byAddress, time: anchors.blockTime })
      .from(reports)
      .leftJoin(anchors, isFirst)
      .where(gt(reports.hash, after))
      .orderBy(asc(reports.hash))
      .limit(PAGE);
    const last = rows.at(-1);
    if (!last) return { reports: count, wrong };
    const said = await reader.all(rows.map(({ hash }) => ask(contracts.reports, reportsAbi, "firstAnchor", [hash])));
    for (const [i, { hash, by, time }] of rows.entries()) {
      const [address, at] = said[i] as (typeof said)[number];
      // The table may not have the newest anchors yet. The contract knows their time, but not their block.
      const isKnown =
        by === null ? at === 0n || at >= end : by === address.toLowerCase() && Number(time) === Number(at) * 1_000;
      if (!isKnown) wrong.push(hash);
    }
    count += rows.length;
    after = last.hash;
  }
}
