import { type LogQuery, type LogReader, type Logs, readBlock } from "@kireal/chain";
import { chainCursors, type Database, type Queries } from "@kireal/db";
import type { Address } from "@kireal/engine";
import type { Log } from "@kireal/service-shared/log";
import { sleep } from "@kireal/service-shared/shutdown";
import { eq, sql } from "drizzle-orm";
import type { AbiEvent, PublicClient } from "viem";

/** A range of blocks. Without an end it covers everything that comes after it too. */
export interface Range {
  readonly from: bigint;
  readonly to: bigint | null;
}
export interface Reading {
  /** The last block that was read. */
  readonly to: bigint;
  /** Changes whenever the rows would change. */
  readonly fingerprint: string;
  /** Makes the rows of a range match what was read. */
  store(tx: Queries, range: Range): Promise<void>;
}
/** The events of one contract and the rows that follow from them. */
export interface Stream {
  readonly name: string;
  readonly address: Address;
  /** Where to start if the contract is already there and the database knows nothing about it. */
  readonly firstBlock: bigint;
  read(from: bigint, to: bigint, whole: boolean, signal: AbortSignal): Promise<Reading>;
}

export function eventStream<const E extends readonly AbiEvent[]>(options: {
  name: string;
  query: LogQuery<E>;
  firstBlock: bigint;
  reader: LogReader;
  replace: (tx: Queries, range: Range, logs: Logs<E>) => Promise<void>;
}): Stream {
  const { name, query, firstBlock, reader, replace } = options;
  return {
    name,
    address: query.address,
    firstBlock,
    async read(from, to, whole, signal) {
      const reading = whole
        ? { logs: await reader.readAll(query, from, to, signal), to }
        : await reader.read(query, from, to, signal, { isFinal: true });
      const logs = reading.logs as unknown as readonly { blockHash: string; logIndex: number }[];
      return {
        to: reading.to,
        fingerprint: logs.map((l) => `${l.blockHash}:${l.logIndex}`).join(),
        store: (tx, range) => replace(tx, range, reading.logs),
      };
    },
  };
}

export interface StreamState {
  /** waiting: the contract doesn't exist yet. catching-up: older blocks are still being read. */
  readonly state: "waiting" | "catching-up" | "live";
  readonly next: bigint;
  readonly safe: bigint;
  readonly head: bigint;
}
export interface FollowOptions {
  readonly db: Database;
  readonly client: PublicClient;
  readonly log: Log;
  readonly signal: AbortSignal;
  readonly report: (name: string, state: StreamState) => void;
  readonly pollMs?: number;
  readonly retryMs?: number;
}

/**
 * Keeps the rows of one stream equal to the chain.
 *
 * Blocks up to the `safe` block can't change any more. They're read once, and the cursor moves past them in the same
 * transaction. Everything after that is read again on every round and replaced as a whole, so a replaced block or an
 * RPC node that lags behind can't leave a wrong row for longer than one round.
 */
export async function follow(stream: Stream, options: FollowOptions): Promise<void> {
  const { log, signal, pollMs = 2_000, retryMs = 5_000 } = options;
  let last = "";
  while (!signal.aborted) {
    try {
      const { more, seen } = await round(stream, options, last);
      last = seen;
      if (!more) await sleep(pollMs, signal);
    } catch (err) {
      if (signal.aborted) return;
      log.warn({ err, stream: stream.name }, "a round failed");
      await sleep(retryMs, signal);
    }
  }
}

export async function round(
  stream: Stream,
  { db, client, signal, report }: Pick<FollowOptions, "db" | "client" | "signal" | "report">,
  last: string,
): Promise<{ more: boolean; seen: string }> {
  const [safe, head] = await Promise.all([readBlock(client, "safe"), readBlock(client, "latest")]);
  const [row] = await db.select().from(chainCursors).where(eq(chainCursors.stream, stream.name));
  // Before the first event, look whether there is a contract at all. Events can't be older than the contract, so the
  // cursor may follow the head until it appears.
  if (!row || row.nextBlock === row.firstBlock) {
    const code = await client.getCode({ address: stream.address, blockNumber: head.number });
    if (code === undefined || code === "0x") {
      const next = head.number + 1n;
      await saveCursor(db, stream.name, { firstBlock: next, nextBlock: next, headBlock: head.number });
      report(stream.name, { state: "waiting", next, safe: safe.number, head: head.number });
      return { more: false, seen: "" };
    }
  }
  const first = row?.firstBlock ?? stream.firstBlock;
  const next = row?.nextBlock ?? stream.firstBlock;

  if (next <= safe.number) {
    // The rows after the safe block stay where they are, so the index still goes as far as before. Only a chain that has
    // become shorter takes some of it away.
    const known = row === undefined ? 0n : smaller(row.headBlock, head.number);
    // The safe block only ever moves forward, so it needn't be asked for again before it's reached.
    for (let from = next; from <= safe.number; ) {
      const reading = await stream.read(from, safe.number, false, signal);
      const range = { from, to: reading.to };
      from = reading.to + 1n;
      const headBlock = reading.to > known ? reading.to : known;
      const cursor = { firstBlock: first, nextBlock: from, headBlock };
      await db.transaction(async (tx) => {
        await reading.store(tx, range);
        await saveCursor(tx, stream.name, cursor);
      });
      const state = from <= safe.number ? "catching-up" : "live";
      report(stream.name, { state, next: from, safe: safe.number, head: head.number });
    }
    return { more: true, seen: "" };
  }

  // About one second of blocks, because the RPC's nodes don't all have the newest block at the same moment.
  const seconds = head.timestamp - safe.timestamp;
  const margin = seconds > 0n ? (head.number - safe.number) / seconds : 1n;
  const to = head.number - margin;
  let seen = last;
  if (to >= next) {
    const reading = await stream.read(next, to, true, signal);
    seen = `${next}|${reading.fingerprint}`;
    // Whoever reads the cursor may count on the rows up to there.
    await db.transaction(async (tx) => {
      if (seen !== last) await reading.store(tx, { from: next, to: null });
      await saveCursor(tx, stream.name, { firstBlock: first, nextBlock: next, headBlock: to });
    });
  }
  report(stream.name, { state: "live", next, safe: safe.number, head: head.number });
  return { more: false, seen };
}

const smaller = (a: bigint, b: bigint) => (a < b ? a : b);

/**
 * `updated_at` says when the index last got further, and not when somebody last looked. Otherwise nobody would notice a
 * node that goes on answering with the same block.
 */
async function saveCursor(
  tx: Queries,
  stream: string,
  values: { firstBlock: bigint; nextBlock: bigint; headBlock: bigint },
): Promise<void> {
  const row = { ...values, updatedAt: sql`now()` };
  const { nextBlock, headBlock } = chainCursors;
  await tx
    .insert(chainCursors)
    .values({ stream, ...row })
    .onConflictDoUpdate({
      target: chainCursors.stream,
      set: row,
      setWhere: sql`(${nextBlock}, ${headBlock}) is distinct from (excluded.next_block, excluded.head_block)`,
    });
}

/** Postgres accepts at most 65,535 parameters in one statement. */
export function* chunks<T>(items: readonly T[], size: number): Generator<T[]> {
  for (let at = 0; at < items.length; at += size) yield items.slice(at, at + size);
}
