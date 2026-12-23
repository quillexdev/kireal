import { readBlock } from "@kireal/chain";
import { chainCursors, type Database, reportFailures, reports } from "@kireal/db";
import type { AlarmName } from "@kireal/service-shared/alarms";
import type { Log } from "@kireal/service-shared/log";
import { secondsBehind, secondsIdle, wantedStreams } from "@kireal/service-shared/progress";
import { OWN_FAILURES } from "@kireal/service-shared/report";
import { count, gt, inArray, sql } from "drizzle-orm";
import type { PublicClient } from "viem";

/** What an alarm is raised with. */
export type Trouble = readonly [name: AlarmName, detail: Readonly<Record<string, string | number>>, about?: string];

/** Whether something goes wrong too often. A share says nothing about one or two failures. */
const often = (failed: number, all: number, share: number) => failed >= 3 && failed > all * share;

/** What the database shows about problems that no single report can see (docs/14 section 1). */
export async function findTrouble(db: Database, volumeBytes: number): Promise<Trouble[]> {
  const [{ attempts, failed, disagreed }, bytes] = await Promise.all([hourlyRates(db), databaseBytes(db)]);
  const found: Trouble[] = [];
  if (often(failed, attempts, 0.2)) found.push(["REPORT_FAILURES", { attempts, failed }]);
  if (often(disagreed, attempts, 0.05)) found.push(["SOURCES_DISAGREE", { attempts, disagreed }]);
  if (bytes > volumeBytes * 0.7) found.push(["DATABASE_FULL", { percent: Math.round((100 * bytes) / volumeBytes) }]);
  return found;
}

// Both in seconds (docs/14 section 1).
const INDEX_LATE = 5 * 60;
const SOURCE_LATE = 2 * 60;

export interface LagOptions {
  readonly db: Database;
  /** The source that the indexer reads. */
  readonly a: PublicClient;
  readonly b: PublicClient | null;
  readonly contractsReady: boolean;
  readonly log: Log;
}

/**
 * Each part of the index that is late. The indexer can't tell by itself, because it may be gone. If source A is late,
 * all parts are. Next to source B that shows sooner, and also that it isn't the indexer's fault.
 */
export async function findLag({ db, a, b, contractsReady, log }: LagOptions): Promise<Trouble[]> {
  const newestOf = (client: PublicClient, source: string) =>
    readBlock(client, "latest").then(
      ({ number, timestamp }) => ({ number, time: Number(timestamp) }),
      (err) => {
        log.warn({ err, source }, "couldn't read the newest block");
        return null;
      },
    );
  const [newest, other] = await Promise.all([newestOf(a, "A"), b && newestOf(b, "B")]);
  // After the newest block, because an index that goes on in between would look late.
  const cursors = await db.select().from(chainCursors);

  /** Null if it's on time. */
  const whyLate = async (stream: string): Promise<Trouble[1] | null> => {
    const cursor = cursors.find((row) => row.stream === stream);
    if (!cursor) return { reason: "it was never read" };
    const idle = secondsIdle(cursor);
    if (idle > INDEX_LATE) return { reason: "it stands still", seconds: Math.round(idle) };
    if (!newest) return null;
    const behind = await secondsBehind(a, cursor, newest).catch((err) => {
      log.warn({ err, stream }, "couldn't tell how far the index is");
      return 0;
    });
    return behind > INDEX_LATE ? { reason: "it is behind the newest block", seconds: Math.round(behind) } : null;
  };
  const found: Trouble[] = [];
  for (const stream of wantedStreams(contractsReady)) {
    const why = await whyLate(stream);
    if (why) found.push(["INDEXER_LAG", { stream, ...why }, stream]);
  }
  const seconds = newest && other ? other.time - newest.time : 0;
  if (seconds > SOURCE_LATE) {
    found.push(["INDEXER_LAG", { source: "A", reason: "it is behind source B", seconds }, "source A"]);
  }
  return found;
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
