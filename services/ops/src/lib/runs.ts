import { opsRuns, type Queries } from "@kireal/db";
import { and, desc, eq, isNotNull, type SQL, sql } from "drizzle-orm";

/** A command that has ended by itself, with what it found. */
export interface Run {
  readonly id: number;
  readonly commit: string;
  readonly passed: boolean;
  readonly summary: Record<string, unknown>;
  readonly startedAt: Date;
  readonly finishedAt: Date;
}

const newestFirst = (db: Queries, where: SQL | undefined, limit: number) =>
  db
    .select()
    .from(opsRuns)
    .where(and(isNotNull(opsRuns.passed), isNotNull(opsRuns.finishedAt), where))
    .orderBy(desc(opsRuns.startedAt), desc(opsRuns.id))
    .limit(limit) as unknown as Promise<Run[]>;

/** The runs of a command that have ended, the newest ones first. */
export const finishedRuns = (db: Queries, command: string, limit = 20): Promise<Run[]> =>
  newestFirst(db, eq(opsRuns.command, command), limit);

/**
 * The newest run of a whole suite for this version, whatever else ran next to it. Only this one counts: after a failure,
 * an older run that has passed proves nothing any more (docs/12 section 4).
 */
export async function newestRunOf(db: Queries, suite: string, commit: string): Promise<Run | null> {
  const isAboutIt = sql`${opsRuns.summary} ? ${suite}`;
  const [run] = await newestFirst(db, and(eq(opsRuns.command, "acceptance"), eq(opsRuns.commit, commit), isAboutIt), 1);
  return run ?? null;
}
