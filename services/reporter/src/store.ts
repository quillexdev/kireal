import { promisify } from "node:util";
import { gzip } from "node:zlib";
import { type ChainCheck, type Database, reportFailures, reportStages, reports, tokens } from "@kireal/db";
import { type KirealError, keccak256 } from "@kireal/engine";
import { jsonValue } from "@kireal/service-shared/json";
import type { StoredLeg } from "@kireal/service-shared/report";
import { inArray } from "drizzle-orm";
import { EnginesDisagree, type FinishedReport, type ReportRequest, type Stage } from "./pipeline.ts";

const compress = promisify(gzip);

/** What a new check of the same report may replace: only one that knows less. A difference that was found stays. */
const KNOWS_LESS: Readonly<Record<ChainCheck, ChainCheck[]>> = {
  unavailable: [],
  partial: ["unavailable"],
  match: ["unavailable", "partial"],
  differs: ["unavailable", "partial"],
  quoted: [],
};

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
      .onConflictDoUpdate({
        target: reports.hash,
        set: { chainCheck: check.status, checks },
        setWhere: inArray(reports.chainCheck, KNOWS_LESS[check.status]),
      });
    await tx
      .insert(tokens)
      .values({ address: snapshot.token.address, ...token })
      .onConflictDoUpdate({ target: tokens.address, set: token });
  });
}

/**
 * Keeps a failure for a month, and returns its number. If the engines disagreed, the snapshot is all that is needed to
 * find out why.
 */
export async function storeFailure(db: Database, request: ReportRequest, error: KirealError): Promise<number | null> {
  const snapshot = error instanceof EnginesDisagree ? { snapshotGzip: await base64(error.snapshotFile) } : {};
  const detail = jsonValue({ ...error.detail, ...snapshot });
  const [stored] = await db
    .insert(reportFailures)
    .values({ ...request, code: error.code, detail })
    .returning({ id: reportFailures.id });
  const status = error.code === "NOT_ERC20" ? "not_erc20" : error.code === "BAD_DECIMALS" ? "bad_decimals" : null;
  if (status !== null) {
    await db
      .insert(tokens)
      .values({ address: request.token, status })
      .onConflictDoUpdate({ target: tokens.address, set: { status } });
  }
  return stored?.id ?? null;
}
const base64 = async (bytes: Uint8Array) => (await compress(bytes)).toString("base64");

export async function storeStage(db: Database, jobId: string, stage: Stage, blockNumber: bigint | null): Promise<void> {
  const row = { stage, blockNumber, at: new Date() };
  await db
    .insert(reportStages)
    .values({ jobId, ...row })
    .onConflictDoUpdate({ target: reportStages.jobId, set: row });
}
