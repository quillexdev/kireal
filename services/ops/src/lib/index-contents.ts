import type { Connection } from "@kireal/db";

/** Rows that follow from blocks below $1. A lock counts only if nothing has happened to it since then. */
const ROWS = {
  "v4-pools": {
    v4_pools: `select (id, currency0, currency1, fee, tick_spacing, hooks, block_number)::text from v4_pools
      where block_number < $1`,
  },
  reports: { anchors: "select t::text from anchors t where block_number < $1" },
  locks: {
    lock_events: "select t::text from lock_events t where block_number < $1",
    locks: `select t::text from locks t where created_block < $1
      and not exists (select 1 from lock_events e where e.lock_id = t.id and e.block_number >= $1)`,
  },
} as const;
export type StreamName = keyof typeof ROWS;
export const STREAMS = Object.keys(ROWS) as StreamName[];

export interface Contents {
  readonly rows: number;
  /** The sum of all rows' hashes. It doesn't depend on their order. */
  readonly hash: string;
}

/** What the tables of one stream contain, for comparing two databases without moving the rows. */
export async function contentsOf(
  { pool }: Connection,
  stream: StreamName,
  before: bigint,
): Promise<Record<string, Contents>> {
  const tables: Record<string, Contents> = {};
  for (const [table, query] of Object.entries(ROWS[stream])) {
    const { rows } = await pool.query<{ rows: number; hash: string }>(
      `select count(*)::integer as rows, coalesce(sum(hashtextextended(line, 0)::numeric), 0)::text as hash
       from (${query}) as found (line)`,
      [String(before)],
    );
    tables[table] = rows[0] as Contents;
  }
  return tables;
}

/** How much room the tables of all streams take on the volume, with their indexes. */
export async function bytesOfIndex({ pool }: Connection): Promise<number> {
  const { rows } = await pool.query<{ bytes: string }>(
    "select sum(pg_total_relation_size(name::regclass)) as bytes from unnest($1::text[]) as tables (name)",
    [Object.values(ROWS).flatMap((tables) => Object.keys(tables))],
  );
  return Number(rows[0]?.bytes);
}

/** Where the final blocks of a stream end, or null before it has started. */
export async function finalBlock({ pool }: Connection, stream: StreamName): Promise<bigint | null> {
  const { rows } = await pool.query<{ next: string }>(
    "select next_block::text as next from chain_cursors where stream = $1",
    [stream],
  );
  return rows[0] === undefined ? null : BigInt(rows[0].next);
}
