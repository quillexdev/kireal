import { randomInt } from "node:crypto";
import { reports } from "@kireal/db";
import { computeReport, type Hex } from "@kireal/engine";
import { count, inArray, lt, sql } from "drizzle-orm";
import type { CommandResult, OpsContext } from "../context.ts";
import { Api } from "../lib/api.ts";

const SAMPLE = 20;
const DAY_SECONDS = 86_400;

/**
 * Downloads some old reports as any visitor can, and computes them again. A report has to stay the same forever, no
 * matter what has changed in the engine, the API or the database since then.
 */
export async function recomputeAudit(context: OpsContext, minimumAgeSeconds = DAY_SECONDS): Promise<CommandResult> {
  const { alarms, life, log } = context;
  const api = new Api(context);
  const chosen = await choose(context, new Date(Date.now() - minimumAgeSeconds * 1_000));
  const mismatched: Hex[] = [];
  let unreachable = 0;
  for (const hash of chosen) {
    life.signal.throwIfAborted();
    let files: readonly [Uint8Array, Uint8Array];
    try {
      files = await Promise.all([api.file(hash, "snapshot"), api.file(hash, "result")]);
    } catch (err) {
      life.signal.throwIfAborted();
      // This says something about the API, and nothing about the report.
      log.warn({ err, report: hash }, "couldn't download a report");
      unreachable++;
      continue;
    }
    try {
      if (!isReproduced(hash, ...files)) mismatched.push(hash);
    } catch (err) {
      // It could be computed once, so this is a difference too.
      log.error({ err, report: hash }, "couldn't compute a report again");
      mismatched.push(hash);
    }
  }
  const run = chosen.length - unreachable;
  const matched = run - mismatched.length;
  if (mismatched.length > 0) {
    await alarms.raise("RECOMPUTE_MISMATCH", { matched, run, mismatched: mismatched.join(" ") });
  }
  const passed = mismatched.length === 0 && (chosen.length === 0 || unreachable < chosen.length / 2);
  return { passed, summary: { matched, run, unreachable, mismatched } };
}

function isReproduced(hash: Hex, snapshot: Uint8Array, published: Uint8Array): boolean {
  const again = computeReport(snapshot);
  return again.hash === hash && Buffer.from(again.result).equals(published);
}

/**
 * Every old report has the same chance. Their numbers mean nothing: they come from one walk through the table, in
 * whatever order that has, so nothing has to be sorted.
 */
async function choose({ database: { db } }: OpsContext, before: Date): Promise<Hex[]> {
  const isOld = lt(reports.createdAt, before);
  const [all] = await db.select({ count: count() }).from(reports).where(isOld);
  const most = all?.count ?? 0;
  const numbers = new Set<number>();
  while (numbers.size < Math.min(SAMPLE, most)) numbers.add(randomInt(most) + 1);
  const numbered = db
    .select({ hash: reports.hash, number: sql<number>`row_number() over ()`.as("number") })
    .from(reports)
    .where(isOld)
    .as("numbered");
  const rows = await db
    .select({ hash: numbered.hash })
    .from(numbered)
    .where(inArray(numbered.number, [...numbers]));
  return rows.map(({ hash }) => hash);
}
