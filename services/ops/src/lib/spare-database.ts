import { randomBytes } from "node:crypto";
import type { Connection } from "@kireal/db";
import type { OpsContext } from "../context.ts";

/** The databases may fill the volume up to here. The rest is for Postgres' own log. */
const FULL = 0.7;

export interface SpareDatabase {
  readonly name: string;
  readonly url: string;
}

/**
 * Lends an empty database on the same server, and removes it again. A process that has to stop waits until it's gone.
 * `bytes` is how much will be written there. `prefix` begins the name, and belongs to one kind of work only.
 */
export async function withSpareDatabase<T>(
  { database, env, life }: OpsContext,
  { prefix, bytes }: { readonly prefix: string; readonly bytes: number },
  use: (spare: SpareDatabase) => Promise<T>,
): Promise<T> {
  const { pool } = database;
  await removeLeftovers(pool, prefix);
  await requireRoom(pool, bytes, env.DATABASE_VOLUME_BYTES);
  const name = `${prefix}${randomBytes(6).toString("hex")}`;
  const url = new URL(env.DATABASE_URL);
  url.pathname = `/${name}`;
  const { promise: gone, resolve: isGone } = Promise.withResolvers<void>();
  life.onExit(`database ${name}`, () => gone);
  try {
    // Without anything that somebody has added to the server's usual template.
    await pool.query(`create database ${name} template template0`);
    return await use({ name, url: url.href });
  } finally {
    await pool.query(`drop database if exists ${name} with (force)`).finally(isGone);
  }
}

/** Those of processes that were killed before they could remove them. One that is in use belongs to somebody else. */
async function removeLeftovers(pool: Connection["pool"], prefix: string): Promise<void> {
  const { rows } = await pool.query<{ name: string }>(
    `select quote_ident(datname) as name from pg_database d
     where starts_with(datname, $1) and not exists (select 1 from pg_stat_activity a where a.datname = d.datname)`,
    [prefix],
  );
  for (const { name } of rows) await pool.query(`drop database if exists ${name}`);
}

/** A volume without room would stop the database, and the whole site with it. */
async function requireRoom(pool: Connection["pool"], bytes: number, volume: number): Promise<void> {
  // Not the sum over `pg_database`, which fails if somebody removes one of the databases at that moment.
  const { rows } = await pool.query<{ used: string }>("select pg_tablespace_size('pg_default') as used");
  const used = Number(rows[0]?.used);
  if (used + bytes <= volume * FULL) return;
  const [has, needs, size] = [used, bytes, volume].map((value) => `${Math.ceil(value / 1e6)} MB`);
  throw new Error(`The database's volume has no room for a copy of ${needs}, because ${has} of its ${size} are used`);
}
