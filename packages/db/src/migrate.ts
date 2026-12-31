import { createHash } from "node:crypto";
import type pg from "pg";
import init from "../migrations/0001_init.sql";
import reportStages from "../migrations/0002_report_stages.sql";
import lockLists from "../migrations/0003_lock_lists.sql";
import hookedPools from "../migrations/0004_hooked_pools.sql";
import corrections from "../migrations/0005_corrections.sql";
import alarmMessages from "../migrations/0006_alarm_messages.sql";
import anchorBlocks from "../migrations/0007_anchor_blocks.sql";
import lastingEvents from "../migrations/0008_lasting_events.sql";
import unsentAlarms from "../migrations/0009_unsent_alarms.sql";
import cursorAddresses from "../migrations/0010_cursor_addresses.sql";
import { LOCKS } from "./lock.ts";

/** Migrations only go forward. A released file never changes, and each one works with the previous version's code. */
export const MIGRATIONS: readonly { readonly version: number; readonly name: string; readonly sql: string }[] = [
  { version: 1, name: "init", sql: init },
  { version: 2, name: "report_stages", sql: reportStages },
  { version: 3, name: "lock_lists", sql: lockLists },
  { version: 4, name: "hooked_pools", sql: hookedPools },
  { version: 5, name: "corrections", sql: corrections },
  { version: 6, name: "alarm_messages", sql: alarmMessages },
  { version: 7, name: "anchor_blocks", sql: anchorBlocks },
  { version: 8, name: "lasting_events", sql: lastingEvents },
  { version: 9, name: "unsent_alarms", sql: unsentAlarms },
  { version: 10, name: "cursor_addresses", sql: cursorAddresses },
];
export const SCHEMA_VERSION = MIGRATIONS.length;

/** Line endings don't change what a migration does. */
const fingerprint = (sql: string) => createHash("sha256").update(sql.replaceAll("\r\n", "\n")).digest("hex");

/** Brings the database to the current version and returns the versions that it applied. Safe to run twice at once. */
export async function migrate(pool: pg.Pool): Promise<number[]> {
  const client = await pool.connect();
  try {
    await client.query("select pg_advisory_lock($1)", [LOCKS.migrate]);
    await client.query(`create table if not exists schema_migrations (
      version integer primary key, name text not null, sha256 text not null, applied_at timestamptz not null default now())`);
    const { rows } = await client.query<{ version: number; sha256: string }>(
      "select version, sha256 from schema_migrations order by version",
    );
    const done = new Map(rows.map((row) => [row.version, row.sha256]));
    const applied: number[] = [];
    for (const { version, name, sql } of MIGRATIONS) {
      const sha256 = fingerprint(sql);
      const previous = done.get(version);
      if (previous !== undefined) {
        if (previous !== sha256) throw new Error(`Migration ${version} was changed after it had been applied`);
        continue;
      }
      await client.query("begin");
      try {
        await client.query(sql);
        await client.query("insert into schema_migrations (version, name, sha256) values ($1, $2, $3)", [
          version,
          name,
          sha256,
        ]);
        await client.query("commit");
      } catch (error) {
        await client.query("rollback");
        throw error;
      }
      applied.push(version);
    }
    return applied;
  } finally {
    // Closing the session also gives back the lock, whatever happened above.
    client.release(true);
  }
}

/** The version of the schema, or 0 before the first migration. */
export async function schemaVersion(pool: pg.Pool): Promise<number> {
  const table = await pool.query<{ name: string | null }>("select to_regclass('schema_migrations') as name");
  if (table.rows[0]?.name == null) return 0;
  const { rows } = await pool.query<{ version: number | null }>(
    "select max(version) as version from schema_migrations",
  );
  return rows[0]?.version ?? 0;
}

/** Waits until the API's deployment has migrated the database. Only the API ever runs migrations. */
export async function waitForSchema(
  pool: pg.Pool,
  { signal, timeoutMs = 300_000 }: { signal: AbortSignal; timeoutMs?: number },
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    signal.throwIfAborted();
    const version = await schemaVersion(pool).catch((error: Error) => error);
    if (typeof version === "number" && version >= SCHEMA_VERSION) return;
    if (Date.now() >= deadline) {
      const state = typeof version === "number" ? `is at version ${version}` : "can't be reached";
      throw new Error(`The database ${state} after ${timeoutMs / 1000} s, but version ${SCHEMA_VERSION} is needed`, {
        cause: typeof version === "number" ? undefined : version,
      });
    }
    await new Promise((done) => setTimeout(done, 2_000));
  }
}
