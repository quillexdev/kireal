import { opsRuns } from "@kireal/db";
import { and, desc, eq, gte, lte, sql } from "drizzle-orm";
import type { Evidence } from "../autopilot/gate.ts";
import type { Command, OpsContext } from "../context.ts";
import { finishedRuns, newestRunOf, type Run } from "../lib/runs.ts";

type Item = Evidence["items"][keyof Evidence["items"]];
type Row = typeof opsRuns.$inferSelect;

/** How many runs prove each of the items that this command knows about. The others are read by people. */
export const RUNS_NEEDED = { rehearsal: 3, live: 1, backup: 2 } as const;

const missing = (detail: string): Item => ({ passed: false, detail });
const proved = (detail: string, runs: readonly Run[]): Item => ({
  passed: true,
  detail,
  runs: runs.map(({ id, commit, startedAt, finishedAt }) => ({
    id,
    commit,
    startedAt: startedAt.toISOString(),
    finishedAt: finishedAt.toISOString(),
  })),
});
const dayOf = (time: Date) => time.toISOString().slice(0, 10);

/**
 * evidence: prints what the runs of this environment prove about its version, as the file for `gate-evidence` wants it.
 * The rehearsal knows about the suites and the backup, and production about the first reports for real tokens.
 */
export const evidence: Command = async (context) => {
  const { APP_COMMIT: commit, APP_ENV } = context.env;
  if (APP_ENV === "staging") {
    throw new Error("The runs of staging aren't part of the evidence. Ask in the rehearsal and in production");
  }
  const items: Record<string, Item> =
    APP_ENV === "production"
      ? { live: await live(context) }
      : { rehearsal: await rehearsal(context), backup: await backup(context) };
  console.log(JSON.stringify({ commit, items }, null, 2));
  return { passed: Object.values(items).every(({ passed }) => passed), summary: { commit, items } };
};

/** docs/15 S9: the whole launch passes three times in a row, and nothing goes wrong in between. */
async function rehearsal({ database: { db }, env }: OpsContext): Promise<Item> {
  const needed = RUNS_NEEDED.rehearsal;
  const isSuite = eq(opsRuns.command, "acceptance");
  // A run with a result names its suites there. The others only say what they were asked to do.
  const isWhole = sql`(${opsRuns.summary} ? 'all' or ${opsRuns.summary} -> 'args' ? 'all')`;
  const newest = await db
    .select()
    .from(opsRuns)
    .where(and(isSuite, isWhole))
    .orderBy(desc(opsRuns.startedAt), desc(opsRuns.id))
    .limit(needed);
  const troubles = newest.map((run) => troubleWith(run, env.APP_COMMIT));
  const trouble = troubles.find((text) => text !== null);
  const passed = trouble === undefined ? newest.length : troubles.indexOf(trouble);
  if (passed < needed) {
    const why = trouble ?? "There is no older run";
    return missing(`${passed} of ${needed} in a row have passed for this version. ${why}`);
  }
  const runs = newest.filter(hasEnded).reverse();
  const [from, until] = [runs[0]?.startedAt, runs.at(-1)?.finishedAt] as [Date, Date];
  // The launch tries a suite once more if it has failed, and somebody may have run one alone.
  const [failed] = await db
    .select({ id: opsRuns.id })
    .from(opsRuns)
    .where(and(isSuite, eq(opsRuns.passed, false), gte(opsRuns.startedAt, from), lte(opsRuns.startedAt, until)))
    .limit(1);
  if (failed) return missing(`The last ${needed} have passed, but a suite failed in between, in run ${failed.id}`);
  return proved(`From ${dayOf(from)} to ${dayOf(until)}, and no suite failed in between`, runs);
}
const hasEnded = (run: Row): run is Row & Run => run.passed !== null && run.finishedAt !== null;

/** Why a run proves nothing. Null if it has passed for this version. */
function troubleWith({ id, commit, passed }: Row, version: string): string | null {
  if (commit !== version) return `Run ${id} was about another version`;
  if (passed === null) return `Run ${id} was interrupted, or hasn't ended yet`;
  return passed ? null : `Run ${id} failed`;
}

async function backup({ database: { db }, env }: OpsContext): Promise<Item> {
  const backups = await finishedRuns(db, "backup");
  const [newest] = backups;
  if (!newest) return missing("There is no backup yet");
  if (!newest.passed) return missing(`The newest backup failed, in run ${newest.id}`);
  const [restored] = await finishedRuns(db, "restore-test", 1);
  if (!restored) return missing("No backup has been restored yet");
  if (!restored.passed) return missing(`The newest try to restore a backup failed, in run ${restored.id}`);
  const made = backups.find(({ passed, summary }) => passed && summary.name === restored.summary.name);
  if (!made) return missing(`Run ${restored.id} has restored a backup that isn't among the newest ones`);
  if ([made, restored].some(({ commit }) => commit !== env.APP_COMMIT)) {
    return missing(`Runs ${made.id} and ${restored.id} weren't both about this version`);
  }
  return proved(`The backup from ${dayOf(made.startedAt)} came back with exactly the same rows`, [made, restored]);
}

async function live({ database: { db }, env }: OpsContext): Promise<Item> {
  const run = await newestRunOf(db, "reports-live", env.APP_COMMIT);
  if (!run) return missing("The suite reports-live hasn't run for this version yet");
  if (!run.passed) return missing(`The newest run of the suite reports-live failed, in run ${run.id}`);
  const cases = run.summary["reports-live"] as readonly unknown[];
  return proved(`All ${cases.length} checks with real tokens passed on ${dayOf(run.finishedAt)}`, [run]);
}
