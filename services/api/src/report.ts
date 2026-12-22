import { promisify } from "node:util";
import { gunzip } from "node:zlib";
import { hookChangesSwaps } from "@kireal/chain";
import { anchors, type Database, reports } from "@kireal/db";
import { type Address, type Hex, parseResult, parseSnapshot, SIZES } from "@kireal/engine";
import { checkedLeg, reportMeta, type StoredLeg } from "@kireal/service-shared/report";
import { and, count, desc, eq } from "drizzle-orm";
import { z } from "zod";
import type { Report } from "./schemas.ts";

const decompress = promisify(gunzip);
const MAX_ANCHORS = 20;
/** The bit pattern that v4 uses for "the hook decides the fee". */
const DYNAMIC_FEE = 0x800000;
/** Reports never change, so the ones that people look at right now are kept. Their anchors aren't part of this. */
const KEPT = 200;
const kept = new Map<Hex, Described>();
/** Reports that are being read. A link that many people open at once is only read for the first one. */
const reading = new Map<Hex, Promise<Described | null>>();

type Described = Omit<Report, "anchors" | "anchorCount">;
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
  const [first, [total]] = await Promise.all([
    db
      .select({ by: anchors.byAddress, time: anchors.blockTime, tx: anchors.txHash, first: anchors.first })
      .from(anchors)
      .where(mine)
      .orderBy(desc(anchors.first), anchors.blockNumber, anchors.logIndex)
      .limit(MAX_ANCHORS),
    db.select({ count: count() }).from(anchors).where(mine),
  ]);
  return {
    ...report,
    anchors: first.map(({ time, ...anchor }) => ({ ...anchor, at: unix(time) })),
    anchorCount: total?.count ?? 0,
  };
}

/** The newest report of a token for one asset. */
export async function newestReport(db: Database, token: Address, quote: "ETH" | "USDG"): Promise<Report | null> {
  const [row] = await db
    .select({ hash: reports.hash })
    .from(reports)
    .where(sameSubject(token, quote))
    .orderBy(desc(reports.blockNumber))
    .limit(1);
  return row ? readReport(db, row.hash) : null;
}
const sameSubject = (token: Address, quote: "ETH" | "USDG") => and(eq(reports.token, token), eq(reports.quote, quote));

export const unix = (time: Date) => Math.floor(time.getTime() / 1000);

/** Puts the two files of a report and what is stored next to them into one readable form. */
export async function describeReport(row: Row): Promise<Described> {
  const snapshotFile = await decompress(row.snapshotGzip);
  const snapshot = parseSnapshot(snapshotFile);
  const data = parseResult(await decompress(row.resultGzip));
  const meta = reportMeta.parse(row.meta);
  const checks = z.array(checkedLeg).parse(row.checks);
  const { token, quote } = snapshot;
  const price = (pool: { readonly sqrtPrice: bigint; readonly zeroForOne: boolean }) =>
    spotPrice(pool, token.decimals, quote.decimals);
  const keyOf = (id: Hex) => {
    const key = meta.v4Pools.find((pool) => pool.id === id);
    if (!key) throw new Error(`The report doesn't say what pool ${id} is`);
    return key;
  };

  return {
    hash: row.hash,
    snapshotHash: row.snapshotHash,
    token: { address: row.token, symbol: meta.symbol, name: meta.name, decimals: token.decimals },
    quote: { asset: row.quote, decimals: quote.decimals },
    blockNumber: String(row.blockNumber),
    blockHash: meta.blockHash as Hex,
    blockTime: row.blockTime,
    supply: String(snapshot.supply),
    sellable: String(data.sellable),
    face: String(data.face),
    reference: data.reference,
    excluded: snapshot.excluded.map((held) => ({ ...held, amount: String(held.amount) })),
    lockedUntil: meta.lockedUntil,
    pools: snapshot.pools.map((pool, index) => {
      const hook = pool.kind === "v4" ? (keyOf(pool.id).hooks as Address) : null;
      return {
        index,
        kind: pool.kind,
        id: pool.id,
        feePips: Number(pool.fee),
        spotPrice: price(pool),
        hook: hook !== null && BigInt(hook) !== 0n && !hookChangesSwaps(hook) ? hook : null,
      };
    }),
    hookedPools: snapshot.hooked.map((pool, index) => {
      const { hooks, fee, tickSpacing } = keyOf(pool.id);
      return {
        index,
        id: pool.id,
        spotPrice: price(pool),
        hook: hooks as Address,
        feePips: fee === DYNAMIC_FEE ? null : fee,
        tickSpacing,
      };
    }),
    sizes: SIZES.map((bps, i) => {
      const size = data.sizes[i];
      if (size?.bps !== bps) throw new Error(`The report has no sale of ${bps} bps`);
      const legs = size.legs.map(({ pool, sold, out }) => {
        const checked = checks.find((leg) => leg.bps === bps && leg.pool === pool);
        return { pool, sold: String(sold), out: String(out), check: checked?.result ?? "unavailable" };
      });
      return {
        bps,
        amount: String(size.amount),
        faceValue: String(size.faceValue),
        engine: { sold: String(size.sold), out: String(size.out), legs },
        quotes: size.quotes.map(({ hook, out }) => ({ pool: hook, out: String(out) })),
        best: { source: size.best.source, pool: size.best.index, out: String(size.best.out) },
        // If the engine sold nothing, the pools were asked whether they really pay nothing.
        check: worst(
          legs.length > 0
            ? legs.map((leg) => leg.check)
            : checks.filter((leg) => leg.bps === bps).map((leg) => leg.result),
        ),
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

const Q192 = 1n << 192n;
/** One whole token in whole units of the quote asset, rounded down to 18 decimal places. Only for display. */
export function spotPrice(
  { sqrtPrice, zeroForOne }: { readonly sqrtPrice: bigint; readonly zeroForOne: boolean },
  tokenDecimals: number,
  quoteDecimals: number,
): string {
  const square = sqrtPrice * sqrtPrice;
  const [over, under] = zeroForOne ? [square, Q192] : [Q192, square];
  const scaled = (over * 10n ** BigInt(18 + tokenDecimals)) / (under * 10n ** BigInt(quoteDecimals));
  const digits = String(scaled).padStart(19, "0");
  return `${digits.slice(0, -18)}.${digits.slice(-18)}`;
}
