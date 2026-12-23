import { opsRuns } from "@kireal/db";
import { jsonValue } from "@kireal/service-shared/json";
import { sleep } from "@kireal/service-shared/shutdown";
import { and, eq, inArray, max } from "drizzle-orm";
import { type CommandResult, type OpsContext, recorded } from "../context.ts";
import { backup } from "./backup.ts";
import { lockAudit } from "./lock-audit.ts";
import { recomputeAudit } from "./recompute-audit.ts";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

export interface Job {
  /** Its name in `ops_runs`. The command with the same name does the same. */
  readonly command: string;
  readonly everyMs: number;
  readonly run: (context: OpsContext) => Promise<CommandResult>;
}
/** docs/06 section 5. */
const JOBS: readonly Job[] = [
  { command: "lock-audit", everyMs: HOUR, run: (context) => lockAudit(context) },
  { command: "recompute-audit", everyMs: DAY, run: (context) => recomputeAudit(context) },
  { command: "backup", everyMs: DAY, run: backup },
];

/**
 * Runs the regular jobs, one at a time, until the process stops. It never fails: a job that does is only tried again a
 * little later, and the others go on.
 */
export async function runJobs(context: OpsContext, { jobs = JOBS, againMs = 10 * MINUTE } = {}): Promise<void> {
  const { signal } = context.life;
  const passed = await lastPassed(context, jobs, againMs);
  const plan = jobs.map((job) => ({ job, at: (passed.get(job.command) ?? Number.NEGATIVE_INFINITY) + job.everyMs }));
  while (!signal.aborted) {
    const next = plan.reduce((first, other) => (other.at < first.at ? other : first));
    await sleep(Math.max(0, next.at - Date.now()), signal);
    if (signal.aborted) return;
    const started = Date.now();
    next.at = (await runJob(context, next.job)) ? started + next.job.everyMs : Date.now() + againMs;
  }
}

async function runJob(context: OpsContext, { command, run }: Job): Promise<boolean> {
  const { life, log } = context;
  try {
    const { passed, summary } = await recorded(context, command, () => run(context));
    log[passed ? "info" : "error"]({ job: command, summary: jsonValue(summary) }, passed ? "job passed" : "job failed");
    return passed;
  } catch (err) {
    // The next process starts it again.
    if (!life.signal.aborted) log.error({ err, job: command }, "job failed");
    return false;
  }
}

/** When each job passed last. A database that doesn't answer is waited for, because the jobs need it too. */
async function lastPassed(
  { database: { db }, life: { signal }, log }: OpsContext,
  jobs: readonly Job[],
  againMs: number,
): Promise<ReadonlyMap<string, number>> {
  const commands = jobs.map(({ command }) => command);
  while (!signal.aborted) {
    try {
      const rows = await db
        .select({ command: opsRuns.command, at: max(opsRuns.startedAt) })
        .from(opsRuns)
        .where(and(eq(opsRuns.passed, true), inArray(opsRuns.command, commands)))
        .groupBy(opsRuns.command);
      return new Map(rows.map(({ command, at }) => [command, Number(at)]));
    } catch (err) {
      log.warn({ err }, "couldn't read when the jobs passed last");
      await sleep(againMs, signal);
    }
  }
  return new Map();
}
