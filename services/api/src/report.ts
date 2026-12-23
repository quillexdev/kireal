import { promisify } from "node:util";
import { gunzip } from "node:zlib";
import { hookChangesSwaps } from "@kireal/chain";
import { anchors, type Database, reports } from "@kireal/db";
import { type Address, type Hex, parseResult, parseSnapshot, viewOf } from "@kireal/engine";
import { checkedLeg, reportMeta, type StoredLeg } from "@kireal/service-shared/report";
import { and, count, desc, eq } from "drizzle-orm";
import { z } from "zod";
import type { Report } from "./schemas.ts";

const decompress = promisify(gunzip);
const MAX_ANCHORS = 20;
/** The bit pattern that v4 uses for "the hook decides the fee". */
const DYNAMIC_FEE = 0x800000;
/** The numbers of a report never change, so the reports that people look at right now are kept. */
const KEPT = 200;
const kept = new Map<Hex, Described>();
/** Reports that are being read. A link that many people open at once is only read for the first one. */
const reading = new Map<Hex, Promise<Described | null>>();

/** Without what is added later. */
type Described = Omit<Report, "correction" | "anchors" | "anchorCount">;
type Row = typeof reports.$inferSelect;

async function findReport(db: Database, hash: Hex): Promise<Described | null> {
  const known = kept.get(hash);
  if (known) {
    // The one that nobody has read for the longest time goes first.
    kept.delete(hash);
    kept.set(hash, known);
    return known;
  }
  const other = reading.get(hash);
  if (other) return other;
  const work = db
    .select()
    .from(reports)
    .where(eq(reports.hash, hash))
    .then(([row]) => (row ? describeReport(row) : null));
  reading.set(hash, work);
  try {
    const report = await work;
    if (report) kept.set(hash, report);
    if (kept.size > KEPT) kept.delete(kept.keys().next().value as Hex);
    return report;
  } finally {
    reading.delete(hash);
  }
}

export async function readReport(db: Database, hash: Hex): Promise<Report | null> {
  const report = await findReport(db, hash);
  if (!report) return null;
  const mine = eq(anchors.reportHash, hash);
  const [first, [total], [own]] = await Promise.all([
    db
      .select({ by: anchors.byAddress, time: anchors.blockTime, tx: anchors.txHash, first: anchors.first })
      .from(anchors)
      .where(mine)
      .orderBy(desc(anchors.first), anchors.blockNumber, anchors.logIndex)
      .limit(MAX_ANCHORS),
    db.select({ count: count() }).from(anchors).where(mine),
    db
      .select({ correction: reports.correction, chainCheck: reports.chainCheck })
      .from(reports)
      .where(eq(reports.hash, hash)),
  ]);
  // If the same report is made again, its check can get better. Nothing else that is kept here ever changes.
  if (own && own.chainCheck !== report.chainCheck) {
    kept.delete(hash);
    return readReport(db, hash);
  }
  return {
    ...report,
    correction: own?.correction ?? null,
    anchors: first.map(({ time, ...anchor }) => ({ ...anchor, at: unix(time) })),
    anchorCount: total?.count ?? 0,
  };
}

/** The newest report of a token for one asset. */
export async function newestReport(db: Database, token: Address, quote: "ETH" | "USDG"): Promise<Report | null> {
  const hash = await newestHash(db, token, quote);
  return hash === null ? null : readReport(db, hash);
}
export async function newestHash(db: Database, token: Address, quote: "ETH" | "USDG"): Promise<Hex | null> {
  const [row] = await db
    .select({ hash: reports.hash })
    .from(reports)
    .where(sameSubject(token, quote))
    .orderBy(desc(reports.blockNumber))
    .limit(1);
  return row?.hash ?? null;
}
const sameSubject = (token: Address, quote: "ETH" | "USDG") => and(eq(reports.token, token), eq(reports.quote, quote));

export const unix = (time: Date) => Math.floor(time.getTime() / 1000);

/** Puts the two files of a report and what is stored next to them into one readable form. */
export async function describeReport(row: Row): Promise<Described> {
  const snapshotFile = await decompress(row.snapshotGzip);
  const view = viewOf(parseSnapshot(snapshotFile), parseResult(await decompress(row.resultGzip)));
  const meta = reportMeta.parse(row.meta);
  const checks = z.array(checkedLeg).parse(row.checks);
  const keyOf = (id: Hex) => {
    const key = meta.v4Pools.find((pool) => pool.id === id);
    if (!key) throw new Error(`The report doesn't say what pool ${id} is`);
    return key;
  };

  return {
    ...view,
    hash: row.hash,
    token: { ...view.token, symbol: meta.symbol, name: meta.name },
    blockHash: meta.blockHash as Hex,
    lockedUntil: meta.lockedUntil,
    pools: view.pools.map((pool) => {
      const hook = pool.kind === "v4" ? (keyOf(pool.id).hooks as Address) : null;
      return { ...pool, hook: hook !== null && BigInt(hook) !== 0n && !hookChangesSwaps(hook) ? hook : null };
    }),
    hookedPools: view.hookedPools.map((pool) => {
      const { hooks, fee, tickSpacing } = keyOf(pool.id);
      return { ...pool, hook: hooks as Address, feePips: fee === DYNAMIC_FEE ? null : fee, tickSpacing };
    }),
    sizes: view.sizes.map((size) => {
      const asked = checks.filter((leg) => leg.bps === size.bps);
      const legs = size.engine.legs.map((leg) => ({
        ...leg,
        check: asked.find(({ pool }) => pool === leg.pool)?.result ?? "unavailable",
      }));
      return {
        ...size,
        engine: { ...size.engine, legs },
        // If the engine sold nothing, the pools were asked whether they really pay nothing.
        check: worst(legs.length > 0 ? legs.map((leg) => leg.check) : asked.map((leg) => leg.result)),
      };
    }),
    chainCheck: row.chainCheck,
    sources: meta.sources,
    v4Pools: meta.v4Pools as Report["v4Pools"],
    skippedPools: meta.skipped,
    skippedCount: Object.values(meta.skippedCounts).reduce((sum, n) => sum + (n ?? 0), 0),
    v2: meta.v2 && { pair: meta.v2.pair as Address, reserve: meta.v2.reserve },
    v4IndexPercent: meta.indexPercent,
    engines: meta.engines,
    snapshotBytes: snapshotFile.length,
    createdAt: unix(row.createdAt),
  };
}

/** Null if there was nothing to check. */
function worst(results: readonly StoredLeg["result"][]): StoredLeg["result"] | null {
  if (results.length === 0) return null;
  if (results.includes("differs")) return "differs";
  return results.includes("unavailable") ? "unavailable" : "match";
}
