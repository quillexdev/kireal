import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import pg from "pg";
import * as schema from "./schema.ts";

export type Database = NodePgDatabase<typeof schema>;
/** What queries need: the database itself, or a transaction in it. */
export type Queries = Omit<Database, "$client">;

export interface Connection {
  readonly db: Database;
  readonly pool: pg.Pool;
  close(): Promise<void>;
}
export interface ConnectOptions {
  /** Shown in pg_stat_activity. */
  readonly name: string;
  readonly max?: number;
  /** How long one statement may take. */
  readonly timeoutMs?: number;
  /** Called when a connection breaks. The pool replaces it by itself. */
  readonly onError?: (error: Error) => void;
}

export function connect(
  url: string,
  { name, max = 10, timeoutMs = 30_000, onError = () => {} }: ConnectOptions,
): Connection {
  const pool = new pg.Pool({
    connectionString: url,
    application_name: name,
    max,
    connectionTimeoutMillis: 10_000,
    idleTimeoutMillis: 30_000,
    // The server ends a statement that takes too long. The second limit is for a server that doesn't answer at all.
    statement_timeout: timeoutMs,
    query_timeout: timeoutMs + 5_000,
    keepAlive: true,
  });
  // The pool itself only listens to connections that nobody uses. One that breaks in the middle of a transaction would
  // end the process.
  let closing = false;
  pool.on("connect", (client) => client.on("error", (error) => closing || onError(error)));
  pool.on("error", () => {});
  const close = () => {
    closing = true;
    return pool.end();
  };
  return { db: drizzle(pool, { schema }), pool, close };
}
