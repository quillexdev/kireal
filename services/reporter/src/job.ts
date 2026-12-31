import type { Database } from "@kireal/db";
import { type ApiCode, isApiCode, KirealError } from "@kireal/engine";
import type { Alarms } from "@kireal/service-shared/alarms";
import type { Log } from "@kireal/service-shared/log";
import type { ReportJob, ReportOutcome } from "@kireal/service-shared/queue";
import { OWN_FAILURES } from "@kireal/service-shared/report";
import type { FinishedReport, Stage } from "./pipeline.ts";
import { storeFailure, storeReport, storeStage } from "./store.ts";

export interface JobOptions {
  readonly db: Database;
  readonly alarms: Alarms;
  readonly log: Log;
  readonly make: (
    request: ReportJob,
    onStage: (stage: Stage, block: bigint | null) => void,
    log: Log,
  ) => Promise<FinishedReport>;
}

/** Makes a report that somebody has asked for, and stores it, or why there is none. It never fails. */
export async function runJob(
  { db, alarms, make, ...options }: JobOptions,
  id: string,
  request: ReportJob,
): Promise<ReportOutcome> {
  const log = options.log.child({ jobId: id, ...request });
  // Written one after another, so that an older stage can't replace a newer one.
  let stages = Promise.resolve();
  const onStage = (stage: Stage, block: bigint | null) => {
    stages = stages
      .then(() => storeStage(db, id, stage, block))
      .catch((err) => log.warn({ err }, "couldn't write the stage"));
  };
  let alarm: Promise<unknown> | undefined;
  try {
    const report = await make(request, onStage, log);
    await storeReport(db, request, report);
    const { hash, check, meta, snapshot } = report;
    const { sources, requests, ms } = meta;
    log.info({ reportHash: hash, block: snapshot.block, check: check.status, sources, requests, ms }, "report");
    if (check.status === "differs")
      alarm = alarms.raise("CHECK_DIFFERS", { reportHash: hash, token: request.token }, request.token);
    return { hash };
  } catch (cause) {
    // Whatever it was, somebody waits for an answer, and the queue would only do the same thing again.
    const known = cause instanceof KirealError && isApiCode(cause.code);
    const error = (known ? cause : new KirealError("INTERNAL", {}, { cause })) as KirealError & { code: ApiCode };
    const { code, detail } = error;
    // With this number, `ops failure-snapshot` finds the snapshot.
    const failure = await storeFailure(db, request, error).catch((err) => {
      log.error({ err }, "couldn't store the failure");
      return null;
    });
    log[OWN_FAILURES.includes(code) ? "error" : "info"]({ code, detail, failure, err: error.cause }, "no report");
    if (code === "ENGINES_DISAGREE") alarm = alarms.raise(code, { ...request, ...detail, failure }, request.token);
    return { error: { code, detail } };
  } finally {
    // A process that has to stop waits for its jobs, and for nothing else.
    await Promise.all([stages, alarm]);
  }
}
