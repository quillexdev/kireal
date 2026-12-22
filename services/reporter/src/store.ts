import { promisify } from "node:util";
import { gzip } from "node:zlib";
import { chainCursors, type Database, reportFailures, reportStages, reports, tokens } from "@kireal/db";
import { type KirealError, keccak256 } from "@kireal/engine";
import { jsonValue } from "@kireal/service-shared/json";
import { OWN_FAILURES, type StoredLeg } from "@kireal/service-shared/report";
import { count, gt, inArray, lt, sql } from "drizzle-orm";
import { EnginesDisagree, type FinishedReport, type ReportRequest, type Stage } from "./pipeline.ts";

const compress = promisify(gzip);

/** Publishes a report. Two requests at the same block give the same report, and only one row. */
export async function storeReport(db: Database, { quote }: ReportRequest, report: FinishedReport): Promise<void> {
  const { snapshotFile, resultFile, snapshot, data, check, meta } = report;
  const [snapshotGzip, resultGzip] = await Promise.all([compress(snapshotFile), compress(resultFile)]);
  const whole = data.sizes.at(-1);
  if (whole?.bps !== 10_000) throw new Error("A report always ends with the whole supply");
  const checks: StoredLeg[] = check.legs.map((leg) => ({
    ...leg,
    quoted: leg.quoted === null ? null : String(leg.quoted),
  }));
  const token = {
    symbol: meta.symbol,
    name: meta.name,
    decimals: snapshot.token.decimals,
    status: "ok" as const,
  };
  await db.transaction(async (tx) => {
    await tx
      .insert(reports)
      .values({
        hash: report.hash,
        token: snapshot.token.address,
        quote,
        blockNumber: snapshot.block,
        blockTime: Number(snapshot.timestamp),
        snapshotHash: keccak256(snapshotFile),
        snapshotGzip,
        resultGzip,
        rawBytes: snapshotFile.length + resultFile.length,
        sellable: data.sellable,
        face: data.face,
        exitFull: whole.best.out,
        exitFullKnown: whole.best.source !== "none",
        chainCheck: check.status,
        checks,
        meta,
      })
      .onConflictDoNothing({ target: reports.hash });
    await tx
      .insert(tokens)
      .values({ address: snapshot.token.address, ...token })
      .onConflictDoUpdate({ target: tokens.address, set: token });
  });
}

/** Keeps a failure for a month. If the engines disagreed, the snapshot is all that is needed to find out why. */
export async function storeFailure(db: Database, request: ReportRequest, error: KirealError): Promise<void> {
  const snapshot = error instanceof EnginesDisagree ? { snapshotGzip: await base64(error.snapshotFile) } : {};
  const detail = jsonValue({ ...error.detail, ...snapshot });
  await db.insert(reportFailures).values({ ...request, code: error.code, detail });
  const status = error.code === "NOT_ERC20" ? "not_erc20" : error.code === "BAD_DECIMALS" ? "bad_decimals" : null;
  if (status === null) return;
  await db
    .insert(tokens)
    .values({ address: request.token, status })
    .onConflictDoUpdate({ target: tokens.address, set: { status } });
}
const base64 = async (bytes: Uint8Array) => (await compress(bytes)).toString("base64");

export async function storeStage(db: Database, jobId: string, stage: Stage, blockNumber: bigint | null): Promise<void> {
  const row = { stage, blockNumber, at: new Date() };
  await db
    .insert(reportStages)
    .values({ jobId, ...row })
    .onConflictDoUpdate({ target: reportStages.jobId, set: row });
}

/** What the indexer has made no progress with for five minutes. It can't tell by itself, because it may be gone. */
export async function stalledStreams(db: Database): Promise<string[]> {
  const rows = await db
    .select({ stream: chainCursors.stream })
    .from(chainCursors)
    .where(lt(chainCursors.updatedAt, sql`now() - interval '5 minutes'`));
  return rows.map(({ stream }) => stream).sort();
}

export interface HourlyRates {
  readonly attempts: number;
  readonly failed: number;
  readonly disagreed: number;
}
export async function hourlyRates(db: Database): Promise<HourlyRates> {
  const anHourAgo = sql`now() - interval '1 hour'`;
  const [[made], failures] = await Promise.all([
    db.select({ count: count() }).from(reports).where(gt(reports.createdAt, anHourAgo)),
    db
      .select({ code: reportFailures.code, count: count() })
      .from(reportFailures)
      .where(sql`${reportFailures.at} > ${anHourAgo} and ${inArray(reportFailures.code, [...OWN_FAILURES])}`)
      .groupBy(reportFailures.code),
  ]);
  const failed = failures.reduce((sum, row) => sum + row.count, 0);
  const disagreed = failures.find((row) => row.code === "SOURCES_DISAGREE")?.count ?? 0;
  return { attempts: (made?.count ?? 0) + failed, failed, disagreed };
}
