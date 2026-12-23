import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { reportFailures } from "@kireal/db";
import { desc, eq, sql } from "drizzle-orm";
import type { Command } from "../context.ts";

/**
 * failure-snapshot <id | latest>: writes the snapshot of a report that failed because the engines disagreed into a file
 * on the volume, and says what is known about the failure. `latest` is the newest one that has a snapshot.
 */
export const failureSnapshot: Command = async ({ database: { db }, env, log }, [which = ""]) => {
  if (which !== "latest" && !/^\d{1,15}$/.test(which)) throw new Error("Usage: failure-snapshot <id | latest>");
  const hasSnapshot = sql`${reportFailures.detail} ? 'snapshotGzip'`;
  const [failure] = await db
    .select()
    .from(reportFailures)
    .where(which === "latest" ? hasSnapshot : eq(reportFailures.id, Number(which)))
    .orderBy(desc(reportFailures.id))
    .limit(1);
  if (!failure) {
    const what = which === "latest" ? "No failure with a snapshot" : `No failure ${which}`;
    throw new Error(`${what} is left. They are kept for 30 days`);
  }
  const { snapshotGzip, ...detail } = failure.detail as { readonly snapshotGzip?: string };
  const known = { ...failure, detail };
  if (snapshotGzip === undefined) {
    log.error(known, "this failure has no snapshot");
    throw new Error(`Failure ${failure.id} has no snapshot, because the engines didn't disagree: ${failure.code}`);
  }
  const folder = join(env.DATA_DIR, "snapshots");
  const file = join(folder, `${failure.id}.snapshot`);
  await mkdir(folder, { recursive: true });
  await writeFile(file, gunzipSync(Buffer.from(snapshotGzip, "base64")));
  log.info(
    { next: `node scripts/ops.mjs ${env.APP_ENV} --get snapshots <folder>` },
    "the snapshot is ready to be fetched",
  );
  return { passed: true, summary: { file, ...known } };
};
