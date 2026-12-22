import { chainCursors, type Database, reportFailures, reports } from "@kireal/db";
import type { AlarmName } from "@kireal/service-shared/alarms";
import { OWN_FAILURES } from "@kireal/service-shared/report";
import { count, gt, inArray, lt, sql } from "drizzle-orm";

export type Trouble = readonly [AlarmName, Readonly<Record<string, string | number>>];

/** Whether something goes wrong too often. A share says nothing about one or two failures. */
const often = (failed: number, all: number, share: number) => failed >= 3 && failed > all * share;

/** What the database shows about problems that no single report can see (docs/14 section 1). */
export async function findTrouble(db: Database, volumeBytes: number): Promise<Trouble[]> {
  const [{ attempts, failed, disagreed }, stalled, bytes] = await Promise.all([
    hourlyRates(db),
    stalledStreams(db),
    databaseBytes(db),
  ]);
  const found: Trouble[] = [];
  if (stalled.length > 0) found.push(["INDEXER_LAG", { streams: stalled.join(" ") }]);
  if (often(failed, attempts, 0.2)) found.push(["REPORT_FAILURES", { attempts, failed }]);
  if (often(disagreed, attempts, 0.05)) found.push(["SOURCES_DISAGREE", { attempts, disagreed }]);
  if (bytes > volumeBytes * 0.7) found.push(["DATABASE_FULL", { percent: Math.round((100 * bytes) / volumeBytes) }]);
  return found;
}

/** What the indexer has made no progress with for five minutes. It can't tell by itself, because it may be gone. */
export async function stalledStreams(db: Database): Promise<string[]> {
  const rows = await db
    .select({ stream: chainCursors.stream })
    .from(chainCursors)
    .where(lt(chainCursors.updatedAt, sql`now() - interval '5 minutes'`));
  return rows.map(({ stream }) => stream).sort();
}

/** What this database takes up on its volume, without Postgres' own log. */
async function databaseBytes(db: Database): Promise<number> {
  const { rows } = await db.execute<{ bytes: string }>(sql`select pg_database_size(current_database()) as bytes`);
  return Number(rows[0]?.bytes);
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
