import { type LogQuery, type LogReader, type Logs, readBlock } from "@kireal/chain";
import { chainCursors, type Database, type Queries } from "@kireal/db";
import type { Address } from "@kireal/engine";
import type { Log } from "@kireal/service-shared/log";
import { sleep } from "@kireal/service-shared/shutdown";
import { and, eq, gt, sql } from "drizzle-orm";
import type { AbiEvent, PublicClient } from "viem";
import { requireRoom } from "./room.ts";

/** A range of blocks. Without an end it covers everything that comes after it too. */
export interface Range {
  readonly from: bigint;
  readonly to: bigint | null;
}
/** The blocks with events, each with its hash and their places in it. It changes whenever the rows would change. */
export type Blocks = ReadonlyMap<bigint, string>;
export interface Reading {
  /** The last block that was read. */
  readonly to: bigint;
  readonly blocks: Blocks;
  /** Makes the rows of a range match what was read. */
  store(tx: Queries, range: Range): Promise<void>;
  /** Has other nodes asked for a while, because this one has left something out. */
  distrust(): void;
}
/** A node has left out events that are on the chain. */
export class LeftOut extends Error {
  constructor(
    message: string,
    /** Everything from this block on has to be read again, even if the cursor is past it. */
    readonly from: bigint | null = null,
  ) {
    super(message);
    this.name = "LeftOut";
  }
}
/** The events of one contract and the rows that follow from them. */
export interface Stream {
  readonly name: string;
  readonly address: Address;
  /** Where to start if the contract is already there and the database knows nothing about it. */
  readonly firstBlock: bigint;
  /** Reads from `from` up to at most `to`, as much as a node gives out at once. */
  read(from: bigint, to: bigint, signal: AbortSignal): Promise<Reading>;
  /** Removes all of its rows. */
  clear(tx: Queries): Promise<void>;
}
/** What every log says about its place, whatever its event is. */
interface Place {
  readonly blockNumber: bigint;
  readonly blockHash: string;
  readonly logIndex: number;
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
    async read(from, to, signal) {
      const { logs, ...reading } = await reader.read(query, from, to, signal);
      const places = logs as unknown as readonly Place[];
      const blocks = new Map<bigint, string>();
      for (const { blockNumber, blockHash, logIndex } of places) {
        blocks.set(blockNumber, `${blocks.get(blockNumber) ?? blockHash}:${logIndex}`);
      }
      const store = async (tx: Queries, range: Range) => {
        const wanted = places.filter(({ blockNumber }) => blockNumber >= range.from);
        try {
          await replace(tx, range, wanted as unknown as Logs<E>);
        } catch (error) {
          if (error instanceof LeftOut) reading.distrust();
          throw error;
        }
      };
      return { ...reading, blocks, store };
    },
    clear: (tx) => replace(tx, { from: 0n, to: null }, []),
  };
}

export interface StreamState {
  /** waiting: the contract doesn't exist yet. catching-up: older blocks are still being read. */
  readonly state: "waiting" | "catching-up" | "live";
  readonly next: bigint;
  readonly safe: bigint;
  readonly head: bigint;
}
/** What a round found in the blocks that can still change, for the next one to compare. */
export interface Seen {
  /** The first of these blocks. */
  readonly next: bigint;
  readonly blocks: Blocks;
  /** Whether the rows from there on are made from them. */
  readonly isStored: boolean;
}
export const NOTHING: Seen = { next: 0n, blocks: new Map(), isStored: false };

export interface FollowOptions {
  readonly db: Database;
  readonly client: PublicClient;
  readonly log: Log;
  readonly signal: AbortSignal;
  readonly report: (name: string, state: StreamState) => void;
  /** The size of Postgres' volume. */
  readonly volumeBytes: number;
  readonly pollMs?: number;
  readonly retryMs?: number;
}

/**
 * Keeps the rows of one stream equal to the chain.
 *
 * Blocks up to the `safe` block can't change any more. They're read once, and the cursor moves past them in the same
 * transaction. Everything after that is read again on every round, and written again from the first block on that isn't
 * the same any more. So a replaced block or an RPC node that lags behind can't leave a wrong row for longer than one
 * round. A node that leaves out events which were there before isn't believed at all.
 */
export async function follow(stream: Stream, options: FollowOptions): Promise<void> {
  const { log, signal, pollMs = 2_000, retryMs = 5_000 } = options;
  let last = NOTHING;
  while (!signal.aborted) {
    try {
      const { more, seen } = await round(stream, options, last);
      last = seen;
      if (!more) await sleep(pollMs, signal);
    } catch (err) {
      if (signal.aborted) return;
      // If the connection broke, nobody knows whether the rows were stored.
      if (!(err instanceof LeftOut)) last = { ...last, isStored: false };
      log.warn({ err, stream: stream.name }, "a round failed");
      await sleep(retryMs, signal);
    }
  }
}

type RoundOptions = Pick<FollowOptions, "db" | "client" | "signal" | "report" | "volumeBytes">;
interface Round {
  /** Whether there's something to do right away. */
  readonly more: boolean;
  readonly seen: Seen;
}

export async function round(stream: Stream, options: RoundOptions, last: Seen): Promise<Round> {
  try {
    return await advance(stream, options, last);
  } catch (error) {
    if (error instanceof LeftOut && error.from !== null) await goBack(options.db, stream.name, error.from);
    throw error;
  }
}

async function advance(stream: Stream, options: RoundOptions, last: Seen): Promise<Round> {
  const { db, client, signal, report } = options;
  const store = async (tx: Queries, reading: Reading, range: Range) => {
    await requireRoom(tx, options.volumeBytes);
    await reading.store(tx, range);
  };
  const [safe, head] = await Promise.all([readBlock(client, "safe"), readBlock(client, "latest")]);
  const row = await cursorOf(stream, db);
  // Before the first event, look whether there is a contract at all. Events can't be older than the contract, so the
  // cursor may follow the head until it appears.
  if (!row || row.nextBlock === row.firstBlock) {
    const code = await client.getCode({ address: stream.address, blockNumber: head.number });
    if (code === undefined || code === "0x") {
      const next = head.number + 1n;
      await saveCursor(db, stream, { firstBlock: next, nextBlock: next, headBlock: head.number });
      report(stream.name, { state: "waiting", next, safe: safe.number, head: head.number });
      return { more: false, seen: NOTHING };
    }
  }
  const first = row?.firstBlock ?? stream.firstBlock;
  const next = row?.nextBlock ?? stream.firstBlock;
  // If somebody has moved the cursor, the rows can be anything.
  let isRight = last.isStored && last.next === next;

  if (next <= safe.number) {
    // The rows after the safe block stay where they are, so the index still goes as far as before. Only a chain that has
    // become shorter takes some of it away.
    const reached = row === undefined ? 0n : smaller(row.headBlock, head.number);
    // The safe block only ever moves forward, so it needn't be asked for again before it's reached.
    for (let from = next; from <= safe.number; ) {
      const reading = await stream.read(from, safe.number, signal);
      const range = { from, to: reading.to };
      const change = await firstChange(client, last.blocks, reading, range);
      // If these rows were made from other blocks, so were the ones after them.
      isRight &&= change === null;
      from = reading.to + 1n;
      const headBlock = reading.to > reached ? reading.to : reached;
      const cursor = { firstBlock: first, nextBlock: from, headBlock };
      await db.transaction(async (tx) => {
        if (!isRight) await store(tx, reading, range);
        await saveCursor(tx, stream, cursor);
      });
      const state = from <= safe.number ? "catching-up" : "live";
      report(stream.name, { state, next: from, safe: safe.number, head: head.number });
    }
    return { more: true, seen: { next: safe.number + 1n, blocks: last.blocks, isStored: isRight } };
  }

  // About one second of blocks, because the RPC's nodes don't all have the newest block at the same moment.
  const seconds = head.timestamp - safe.timestamp;
  const margin = seconds > 0n ? (head.number - safe.number) / seconds : 1n;
  const to = head.number - margin;
  let seen = last;
  if (to >= next) {
    const blocks = new Map<bigint, string>();
    // Anyone can fill these blocks with more events than the memory holds, so there's only ever one part of them in it.
    const read = async (from: bigint) => {
      const reading = await stream.read(from, to, signal);
      const range = { from, to: reading.to < to ? reading.to : null };
      const change = await firstChange(client, last.blocks, reading, range);
      for (const [number, block] of reading.blocks) blocks.set(number, block);
      return { ...reading, range, change: isRight ? change : from };
    };
    let part = await read(next);
    while (part.change === null && part.range.to !== null) part = await read(part.to + 1n);
    // Whoever reads the cursor may count on the rows up to there.
    await db.transaction(async (tx) => {
      const { change } = part;
      if (change !== null) {
        // Events can have moved to later blocks, so all rows from here on are written again.
        await store(tx, part, { from: change, to: part.range.to });
        while (part.range.to !== null) {
          part = await read(part.to + 1n);
          await store(tx, part, part.range);
        }
      }
      await saveCursor(tx, stream, { firstBlock: first, nextBlock: next, headBlock: to });
    });
    seen = { next, blocks, isStored: true };
  }
  report(stream.name, { state: "live", next, safe: safe.number, head: head.number });
  return { more: false, seen };
}

/** The first block in a range whose events aren't the ones that were known. Null if there is none. */
async function firstChange(
  client: PublicClient,
  known: Blocks,
  { to, blocks, distrust }: Reading,
  range: Range,
): Promise<bigint | null> {
  let first: bigint | null = null;
  for (const number of [...known.keys(), ...blocks.keys()]) {
    const isInside = number >= range.from && (range.to === null || number <= range.to);
    if (isInside && known.get(number) !== blocks.get(number) && (first === null || number < first)) first = number;
  }
  if (first === null || first > to) return first;
  const [before, now] = [known.get(first) ?? "", blocks.get(first) ?? ""];
  // Events don't vanish from a block that is still the same one.
  if (now.length < before.length && before.startsWith((await readBlock(client, first)).hash)) {
    distrust();
    throw new LeftOut(`Events of block ${first} are missing`);
  }
  return first;
}

const smaller = (a: bigint, b: bigint) => (a < b ? a : b);

/**
 * Where a stream goes on. If its rows are about another contract, because Kireal's contracts have been deployed again,
 * they go, and the stream begins like a new one.
 */
async function cursorOf({ name, address, clear }: Stream, db: Database) {
  const isOwn = eq(chainCursors.stream, name);
  const [row] = await db.select().from(chainCursors).where(isOwn);
  if (!row || row.address === null || row.address === address) return row;
  await db.transaction(async (tx) => {
    await clear(tx);
    await tx.delete(chainCursors).where(isOwn);
  });
  return undefined;
}

/**
 * `updated_at` says when the index last got further, and not when somebody last looked. Otherwise nobody would notice a
 * node that goes on answering with the same block.
 */
async function saveCursor(
  tx: Queries,
  { name, address }: Stream,
  values: { firstBlock: bigint; nextBlock: bigint; headBlock: bigint },
): Promise<void> {
  const row = { ...values, address, updatedAt: sql`now()` };
  const { nextBlock, headBlock } = chainCursors;
  await tx
    .insert(chainCursors)
    .values({ stream: name, ...row })
    .onConflictDoUpdate({
      target: chainCursors.stream,
      set: row,
      setWhere: sql`(${nextBlock}, ${headBlock}) is distinct from (excluded.next_block, excluded.head_block)`,
    });
}

/** Everything from this block on is read again. Until then nobody may count on it. */
async function goBack(db: Queries, stream: string, block: bigint): Promise<void> {
  const from = sql`greatest(${chainCursors.firstBlock}, ${block}::bigint)`;
  await db
    .update(chainCursors)
    .set({ nextBlock: from, headBlock: sql`${from} - 1` })
    .where(and(eq(chainCursors.stream, stream), gt(chainCursors.nextBlock, from)));
}

/** Postgres accepts at most 65,535 parameters in one statement. */
export function* chunks<T>(items: readonly T[], size: number): Generator<T[]> {
  for (let at = 0; at < items.length; at += size) yield items.slice(at, at + size);
}
