import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, rename, rm, stat, statfs, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { type Connection, connect, type Queries } from "@kireal/db";
import { toJson } from "@kireal/service-shared/json";
import { scrub } from "@kireal/service-shared/log";
import { sql } from "drizzle-orm";
import { z } from "zod";
import type { CommandResult, OpsContext } from "../context.ts";

/** What a restored copy must have exactly as it was: what can't be made again, or only with a lot of time. */
const TABLES = [
  "reports",
  "locks",
  "lock_events",
  "anchors",
  "tokens",
  "v4_pools",
  "settings",
  "chain_cursors",
] as const;
/** The queue can't start without what these say. Its other tables hold jobs, and none of those may run again. */
const QUEUE_SHAPE = ["version", "queue", "bam"];

const KEPT = 7;
/** A new backup needs at most this much more room than the one before it. */
const GROWTH = 1.5;
/** How long one program or one statement may take. */
const LONGEST_MS = 30 * 60_000;
/** A restored copy may fill the database's volume up to here. The rest is for Postgres' own log. */
const FULL = 0.7;

// Each backup is a folder that is named after its time. It has this name only when it's complete.
const FINISHED = /^\d{8}T\d{9}Z$/;
const UNFINISHED = ".unfinished";
const DUMP = "database.dump";
const CONTENTS = "contents.json";

const contentsSchema = z.object({
  commit: z.string(),
  /** How much room the database took. */
  bytes: z.number(),
  tables: z.record(z.string(), z.object({ rows: z.number(), hash: z.string() })),
});
type Contents = z.infer<typeof contentsSchema>;
type Tables = Contents["tables"];

/** Writes the whole database into a file on the volume, and keeps the newest seven. */
export async function backup(context: OpsContext): Promise<CommandResult> {
  const { alarms, life } = context;
  try {
    return await makeBackup(context);
  } catch (error) {
    // The next process makes it again.
    if (life.signal.aborted) throw error;
    const message = error instanceof Error ? scrub(error.message).slice(0, 500) : "unknown";
    await alarms.raise("BACKUP_FAILED", { message });
    throw error;
  }
}

async function makeBackup(context: OpsContext): Promise<CommandResult> {
  const { env } = context;
  const started = Date.now();
  await mkdir(env.BACKUP_DIR, { recursive: true });
  await removeLeftovers(env.BACKUP_DIR);
  await makeRoom(context);
  const name = new Date(started).toISOString().replaceAll(/[-:.]/g, "");
  const folder = join(env.BACKUP_DIR, name);
  const unfinished = folder + UNFINISHED;
  await mkdir(unfinished);
  try {
    const dump = join(unfinished, DUMP);
    const contents = await dumpTo(dump, context);
    await writeFile(join(unfinished, CONTENTS), toJson(contents), { flush: true });
    const list = await postgres("pg_restore", ["--list", dump], context);
    const missing = TABLES.filter((table) => !list.includes(` TABLE DATA public ${table} `));
    if (missing.length > 0) throw new Error(`The backup has no ${missing.join(", ")}`);
    const { size } = await stat(dump);
    await rename(unfinished, folder);
    const kept = await removeOld(env.BACKUP_DIR, name);
    const rows = rowsIn(contents.tables);
    return { passed: true, summary: { name, bytes: size, seconds: secondsSince(started), kept, rows } };
  } finally {
    await rm(unfinished, { recursive: true, force: true });
  }
}

/** Writes the dump, and returns what the tables have at that moment. The database goes on changing meanwhile. */
async function dumpTo(file: string, context: OpsContext): Promise<Contents> {
  const { env } = context;
  const source = patient(env.DATABASE_URL, context);
  try {
    return await source.db.transaction(
      async (tx) => {
        const { rows } = await tx.execute<{ snapshot: string; bytes: string }>(
          sql`select pg_export_snapshot() as snapshot, pg_database_size(current_database()) as bytes`,
        );
        const [now] = rows;
        if (!now) throw new Error("The database gave no snapshot");
        const jobs = await jobTables(tx);
        await postgres(
          "pg_dump",
          [
            "--format=custom",
            "--compress=zstd",
            "--no-password",
            "--lock-wait-timeout=60s",
            `--snapshot=${now.snapshot}`,
            `--file=${file}`,
            ...jobs.map((table) => `--exclude-table-data=${table}`),
          ],
          context,
        );
        return { commit: env.APP_COMMIT, bytes: Number(now.bytes), tables: await contentsOf(tx, TABLES, context) };
      },
      { isolationLevel: "repeatable read", accessMode: "read only" },
    );
  } finally {
    await source.close();
  }
}

/** The tables of the queue whose rows stay behind, as pg_dump wants them. */
async function jobTables(tx: Queries): Promise<string[]> {
  const { rows } = await tx.execute<{ name: string }>(sql`
    select relname as name from pg_class
    where relnamespace = to_regnamespace('pgboss') and relkind in ('r', 'p') and relname not in ${QUEUE_SHAPE}`);
  return rows.map(({ name }) => `"pgboss"."${name}"`);
}

/** Counts and hashes the rows inside the database, because there can be millions. Their order doesn't matter. */
async function contentsOf(db: Queries, tables: readonly string[], { life }: OpsContext): Promise<Tables> {
  const contents: Tables = {};
  for (const table of tables) {
    life.signal.throwIfAborted();
    const { rows } = await db.execute<{ rows: number; hash: string }>(sql`
      select count(*)::integer as rows, coalesce(sum(hashtextextended(t::text, 0)::numeric), 0)::text as hash
      from ${sql.identifier(table)} t`);
    if (rows[0]) contents[table] = rows[0];
  }
  return contents;
}
const rowsIn = (tables: Tables) => Object.fromEntries(Object.entries(tables).map(([table, { rows }]) => [table, rows]));

/** Restores the newest backup into an empty database on the same server, compares it, and removes it again. */
export async function restoreTest(context: OpsContext): Promise<CommandResult> {
  const { database, env, life } = context;
  const started = Date.now();
  const name = (await finishedIn(env.BACKUP_DIR)).at(-1);
  if (!name) throw new Error("There is no backup yet");
  const folder = join(env.BACKUP_DIR, name);
  const expected = contentsSchema.parse(JSON.parse(await readFile(join(folder, CONTENTS), "utf8")));
  await removeOldCopies(database);
  await requireRoom(database, expected.bytes, env.DATABASE_VOLUME_BYTES);

  const copyName = `${COPY}${randomBytes(6).toString("hex")}`;
  const url = new URL(env.DATABASE_URL);
  url.pathname = `/${copyName}`;
  const copy = patient(url.href, context);
  const { promise: gone, resolve: isGone } = Promise.withResolvers<void>();
  // A process that has to stop waits until the copy is gone.
  life.onExit("restored copy", () => gone);
  try {
    // Without anything that somebody has added to the server's usual template.
    await database.pool.query(`create database ${copyName} template template0`);
    await postgres(
      "pg_restore",
      ["--exit-on-error", "--no-owner", "--no-privileges", "--no-password", `--dbname=${copyName}`, join(folder, DUMP)],
      context,
    );
    const restored = await contentsOf(copy.db, Object.keys(expected.tables), context);
    const different = Object.entries(expected.tables).flatMap(([table, contents]) =>
      isDeepStrictEqual(restored[table], contents) ? [] : [{ table, expected: contents, restored: restored[table] }],
    );
    const passed = different.length === 0;
    return { passed, summary: { name, seconds: secondsSince(started), rows: rowsIn(restored), different } };
  } finally {
    await copy
      .close()
      .finally(() => database.pool.query(`drop database if exists ${copyName} with (force)`))
      .finally(isGone);
  }
}

const COPY = "kireal_restore_";
/** Copies of processes that were killed before they could remove them. One that is in use belongs to somebody else. */
async function removeOldCopies({ pool }: Connection): Promise<void> {
  const { rows } = await pool.query<{ name: string }>(
    `select quote_ident(datname) as name from pg_database d
     where starts_with(datname, $1) and not exists (select 1 from pg_stat_activity a where a.datname = d.datname)`,
    [COPY],
  );
  for (const { name } of rows) await pool.query(`drop database if exists ${name}`);
}

/** A volume without room would stop the database, and the whole site with it. */
async function requireRoom({ pool }: Connection, bytes: number, volume: number): Promise<void> {
  const { rows } = await pool.query<{ used: string }>("select sum(pg_database_size(oid)) as used from pg_database");
  const used = Number(rows[0]?.used);
  if (used + bytes <= volume * FULL) return;
  const [has, needs, size] = [used, bytes, volume].map((value) => `${Math.ceil(value / 1e6)} MB`);
  throw new Error(`The database's volume has no room for a copy of ${needs}, because ${has} of its ${size} are used`);
}

/** The complete backups, the oldest first. */
async function finishedIn(folder: string): Promise<string[]> {
  if (!existsSync(folder)) return [];
  return (await readdir(folder)).filter((name) => FINISHED.test(name)).sort();
}
/** Keeps the one that was just made, whatever the clock says, and the newest ones next to it. Returns how many stay. */
async function removeOld(folder: string, made: string): Promise<number> {
  const others = (await finishedIn(folder)).filter((name) => name !== made);
  const old = others.slice(0, -(KEPT - 1));
  for (const name of old) await rm(join(folder, name), { recursive: true, force: true });
  return others.length - old.length + 1;
}
/**
 * Seven large backups don't fit on the volume. Then the oldest ones go before the new one is there, but the newest one
 * always stays.
 */
async function makeRoom({ env, log }: OpsContext): Promise<void> {
  const names = await finishedIn(env.BACKUP_DIR);
  const newest = names.pop();
  if (!newest) return;
  const { size } = await stat(join(env.BACKUP_DIR, newest, DUMP));
  for (const name of names) {
    const { bavail, bsize } = await statfs(env.BACKUP_DIR);
    if (bavail * bsize > GROWTH * size) return;
    await rm(join(env.BACKUP_DIR, name), { recursive: true, force: true });
    log.warn({ backup: name }, "removed a backup early, because the volume is full");
  }
}
/** What a process has left behind that was killed in the middle of a backup. */
async function removeLeftovers(folder: string): Promise<void> {
  for (const name of await readdir(folder)) {
    if (!name.endsWith(UNFINISHED)) continue;
    const { mtimeMs } = await stat(join(folder, name));
    // Another process may be writing a younger one.
    if (Date.now() - mtimeMs > 2 * LONGEST_MS) await rm(join(folder, name), { recursive: true, force: true });
  }
}

/** A connection for statements that look at everything. */
const patient = (url: string, { log }: OpsContext): Connection =>
  connect(url, {
    name: "ops backup",
    max: 1,
    timeoutMs: LONGEST_MS,
    onError: (err) => log.warn({ err }, "a connection for the backup broke"),
  });

/**
 * Runs one of Postgres' own programs. How it reaches the database is only in its environment: every process on this
 * machine can read its arguments.
 */
function postgres(program: "pg_dump" | "pg_restore", args: readonly string[], context: OpsContext): Promise<string> {
  const { env, life } = context;
  const { hostname, port, username, password, pathname, searchParams } = new URL(env.DATABASE_URL);
  const connection = {
    PGHOST: hostname.replaceAll(/[[\]]/g, ""),
    PGPORT: port || "5432",
    PGUSER: decodeURIComponent(username),
    PGPASSWORD: decodeURIComponent(password),
    PGDATABASE: decodeURIComponent(pathname.slice(1)),
    PGSSLMODE: searchParams.get("sslmode") ?? "prefer",
  };
  const secrets = [connection.PGPASSWORD, connection.PGHOST].filter(Boolean);
  return new Promise((resolve, reject) => {
    const { PATH = "" } = process.env;
    const child = spawn(program, args, {
      env: { PATH, LC_ALL: "C", PGCONNECT_TIMEOUT: "10", ...connection },
      stdio: ["ignore", "pipe", "pipe"],
      signal: life.signal,
      timeout: LONGEST_MS,
    });
    let output = "";
    let complaints = "";
    let failure: Error | undefined;
    child.on("error", (error) => {
      failure = error;
    });
    child.stdout.on("data", (data: Buffer) => {
      output += data;
    });
    child.stderr.on("data", (data: Buffer) => {
      complaints = (complaints + data).slice(-4_000);
    });
    // Only now does nobody write to the file any more.
    child.on("close", (code, ended) => {
      if (code === 0) return resolve(output);
      const said = secrets.reduce((text, secret) => text.replaceAll(secret, "[removed]"), complaints.trim());
      reject(failure ?? new Error(`${program} ended with ${code ?? ended}: ${said.split("\n").slice(-6).join(" | ")}`));
    });
  });
}

const secondsSince = (started: number) => Math.round((Date.now() - started) / 1_000);
