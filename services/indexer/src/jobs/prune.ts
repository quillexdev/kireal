import { type Database, opsRuns, reportFailures, reportStages } from "@kireal/db";
import type { Log } from "@kireal/service-shared/log";
import { sleep } from "@kireal/service-shared/shutdown";
import { lt, sql } from "drizzle-orm";

const DAY_MS = 86_400_000;

/** Removes old failures and old records of work. Reports, locks and anchors are never removed. */
export async function prune(db: Database): Promise<{ failures: number; runs: number; stages: number }> {
  const failures = await db.delete(reportFailures).where(lt(reportFailures.at, sql`now() - interval '30 days'`));
  const runs = await db.delete(opsRuns).where(lt(opsRuns.startedAt, sql`now() - interval '90 days'`));
  const stages = await db.delete(reportStages).where(lt(reportStages.at, sql`now() - interval '1 day'`));
  return { failures: failures.rowCount ?? 0, runs: runs.rowCount ?? 0, stages: stages.rowCount ?? 0 };
}

export async function pruneDaily(db: Database, log: Log, signal: AbortSignal): Promise<void> {
  while (!signal.aborted) {
    await prune(db).then(
      (removed) => log.info(removed, "pruned"),
      (err) => log.warn({ err }, "couldn't prune"),
    );
    await sleep(DAY_MS, signal);
  }
}
