import { opsRuns } from "@kireal/db";
import { jsonValue } from "@kireal/service-shared/json";
import { sleep } from "@kireal/service-shared/shutdown";
import { and, desc, eq, inArray, min, type SQL, sql } from "drizzle-orm";
import { z } from "zod";
import { type CommandResult, type OpsContext, recorded } from "../context.ts";
import { backup, restoreTest } from "./backup.ts";
import { raiseDaily } from "./daily-alarm.ts";
import { indexCheck } from "./index-check.ts";
import { lockAudit } from "./lock-audit.ts";
import { recomputeAudit } from "./recompute-audit.ts";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

export interface Job {
  /** Its name in `ops_runs`. The command with the same name does the same. */
  readonly command: string;
  readonly everyMs: number;
  /** If it hasn't passed for so long, somebody has to look. */
  readonly overdueMs: number;
  /** How long it rests after a failure, if the usual time is too short for it. */
  readonly againMs?: number;
  /** A summary with `unfinished: true` says that one run wasn't enough, and that the next one shouldn't take long. */
  readonly run: (context: OpsContext) => Promise<CommandResult>;
}
/** docs/06 section 5. */
const JOBS: readonly Job[] = [
  { command: "lock-audit", everyMs: HOUR, overdueMs: 6 * HOUR, run: (context) => lockAudit(context) },
  { command: "recompute-audit", everyMs: DAY, overdueMs: 2 * DAY, run: (context) => recomputeAudit(context) },
  { command: "backup", everyMs: DAY, overdueMs: 2 * DAY, run: backup },
  // It copies the whole database, and that's too much work for every ten minutes.
  { command: "restore-test", everyMs: DAY, overdueMs: 2 * DAY, againMs: HOUR, run: restoreTest },
  { command: "index-check", everyMs: DAY, overdueMs: 2 * DAY, run: (context) => indexCheck(context) },
];
/** How often things are looked at or tried again. */
const TIMES = {
  /** After a failure. */
  againMs: 10 * MINUTE,
  /** After a run that wasn't enough. The first walk of index-check takes days, and public nodes shouldn't feel it. */
  moreMs: HOUR,
  /** Whether a job is overdue. */
  lookMs: 10 * MINUTE,
};
type Times = Readonly<typeof TIMES>;

/**
 * Runs the regular jobs, one at a time, until the process stops. It never fails: a job that does is only tried again a
 * little later, and the others go on. Whether one is overdue is looked at from outside, because a job can also hang.
 */
export async function runJobs(
  context: OpsContext,
  { jobs = JOBS, ...changed }: Partial<Times> & { readonly jobs?: readonly Job[] } = {},
): Promise<void> {
  const times = { ...TIMES, ...changed };
  await Promise.all([takeTurns(context, jobs, times), lookForOverdue(context, jobs, times)]);
}

async function takeTurns(context: OpsContext, jobs: readonly Job[], { againMs, moreMs }: Times): Promise<void> {
  const { signal } = context.life;
  const last = await lastPassed(context, jobs, againMs);
  const plan = jobs.map((job) => {
    const run = last.get(job.command);
    if (!run) return { job, at: Number.NEGATIVE_INFINITY };
    return { job, at: Number(run.at) + (isUnfinished(run.summary) ? moreMs : job.everyMs) };
  });
  while (!signal.aborted) {
    const next = plan.reduce((first, other) => (other.at < first.at ? other : first));
    await sleep(Math.max(0, next.at - Date.now()), signal);
    if (signal.aborted) return;
    const started = Date.now();
    const { everyMs, againMs: restMs = againMs } = next.job;
    const ending = await runJob(context, next.job);
    if (ending === "done") next.at = started + everyMs;
    else next.at = Date.now() + (ending === "unfinished" ? moreMs : restMs);
  }
}

const isUnfinished = (summary: unknown) => z.object({ unfinished: z.literal(true) }).safeParse(summary).success;

async function runJob(context: OpsContext, { command, run }: Job): Promise<"done" | "unfinished" | "failed"> {
  const { life, log } = context;
  try {
    const { passed, summary } = await recorded(context, command, () => run(context));
    log[passed ? "info" : "error"]({ job: command, summary: jsonValue(summary) }, passed ? "job passed" : "job failed");
    if (isUnfinished(summary)) return "unfinished";
    return passed ? "done" : "failed";
  } catch (err) {
    // The next process starts it again.
    if (!life.signal.aborted) log.error({ err, job: command }, "job failed");
    return "failed";
  }
}

interface LastRun {
  readonly at: Date;
  readonly summary: unknown;
}
/** The run with which each job passed last. A database that doesn't answer is waited for, because the jobs need it too. */
async function lastPassed(
  { database: { db }, life: { signal }, log }: OpsContext,
  jobs: readonly Job[],
  againMs: number,
): Promise<ReadonlyMap<string, LastRun>> {
  const { command, startedAt: at, passed, summary } = opsRuns;
  const isOne = inArray(command, commandsOf(jobs));
  while (!signal.aborted) {
    try {
      const rows = await db
        .selectDistinctOn([command], { command, at, summary })
        .from(opsRuns)
        .where(and(eq(passed, true), isOne))
        .orderBy(command, desc(at));
      return new Map(rows.map((row) => [row.command, row]));
    } catch (err) {
      log.warn({ err }, "couldn't read when the jobs passed last");
      await sleep(againMs, signal);
    }
  }
  return new Map();
}
const commandsOf = (jobs: readonly Job[]) => jobs.map(({ command }) => command);

/** Raises JOB_OVERDUE once a day for each job that hasn't passed for too long. */
async function lookForOverdue(context: OpsContext, jobs: readonly Job[], { lookMs }: Times): Promise<void> {
  const { database, life, log } = context;
  const begun = Date.now();
  for (;;) {
    // A process that has just started runs what is due first.
    await sleep(lookMs, life.signal);
    if (life.signal.aborted) return;
    try {
      const { command, startedAt, passed } = opsRuns;
      const rows = await database.db
        .select({
          command,
          first: min(startedAt),
          passed: sql`max(${startedAt}) filter (where ${passed})`.mapWith(startedAt) as SQL<Date | null>,
        })
        .from(opsRuns)
        .where(inArray(command, commandsOf(jobs)))
        .groupBy(command);
      for (const job of jobs) {
        const row = rows.find((row) => row.command === job.command);
        // A job that has never passed counts from the first time that it was tried here.
        const since = Number(row?.passed ?? row?.first ?? begun);
        if (Date.now() - since <= job.overdueMs) continue;
        const hours = Math.floor((Date.now() - since) / HOUR);
        const detail = { job: job.command, hours, lastPassed: row?.passed?.toISOString() ?? "never" };
        await raiseDaily(context, "JOB_OVERDUE", detail, job.command);
      }
    } catch (err) {
      if (!life.signal.aborted) log.warn({ err }, "couldn't look for jobs that are overdue");
    }
  }
}
