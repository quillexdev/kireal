import type { Queries } from "@kireal/db";
import { sql } from "drizzle-orm";

/** How much of Postgres' volume may be used before the index stops. */
const MOST = 0.95;

/**
 * Fails while the volume is almost full. Every event of Kireal's contracts is kept, and anybody can cause as many as they
 * pay for. Without room Postgres would stop, and the whole site with it. Its own log counts too: it grows with everything
 * that is written, and gets shorter again some minutes later.
 */
export async function requireRoom(db: Queries, volumeBytes: number): Promise<void> {
  const { rows } = await db.execute<{ used: string }>(
    sql`select pg_tablespace_size('pg_default') + (select sum(size) from pg_ls_waldir()) as used`,
  );
  if (Number(rows[0]?.used) > volumeBytes * MOST) throw new Error("The database's volume is almost full");
}
