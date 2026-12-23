import { ETH, type LogReader, type Logs } from "@kireal/chain";
import { type LockEventKind, lockEvents, locks, type Queries } from "@kireal/db";
import type { Address, Hex } from "@kireal/engine";
import { locksAbi } from "@kireal/engine/abi";
import { and, desc, gte, inArray, lt, lte, sql } from "drizzle-orm";
import type { AbiEvent } from "viem";
import type { BlockTimes } from "./block-times.ts";
import { chunks, eventStream, LeftOut, type Range, type Stream } from "./stream.ts";

const events = locksAbi.filter((item) => item.type === "event") as Extract<(typeof locksAbi)[number], AbiEvent>[];
type LockLogs = Logs<typeof events>;

export function lockStream(address: Address, firstBlock: bigint, reader: LogReader, times: BlockTimes): Stream {
  return eventStream({
    name: "locks",
    query: { address, events },
    firstBlock,
    reader,
    replace: async (tx, range, logs) => replaceLocks(tx, range, logs, await times(logs)),
  });
}

const lower = (address: Address) => address.toLowerCase() as Address;

/** What each event says about a lock. `account` is who the lock belongs to afterwards, or who it was offered to. */
function describe(log: LockLogs[number]): { kind: LockEventKind; account: Address; amount: bigint | null } {
  switch (log.eventName) {
    case "LockCreated":
      return { kind: "created", account: lower(log.args.beneficiary), amount: log.args.total };
    case "LockReleased":
      return { kind: "released", account: lower(log.args.beneficiary), amount: log.args.amount };
    case "BeneficiaryTransferStarted":
      return { kind: "offered", account: lower(log.args.to), amount: null };
    case "BeneficiaryTransferred":
      return { kind: "transferred", account: lower(log.args.to), amount: null };
  }
}

async function replaceLocks(
  tx: Queries,
  { from, to }: Range,
  logs: LockLogs,
  times: ReadonlyMap<Hex, Date>,
): Promise<void> {
  const within = (column: typeof lockEvents.blockNumber | typeof locks.createdBlock) =>
    and(gte(column, from), to === null ? undefined : lte(column, to));
  const timeOf = (hash: Hex) => times.get(hash) as Date;

  // The contract numbers its locks one after another, so it shows if a node has left one out.
  const [before] = await tx
    .select({ id: locks.id, block: locks.createdBlock })
    .from(locks)
    .where(lt(locks.createdBlock, from))
    .orderBy(desc(locks.id))
    .limit(1);
  let newest = before ?? { id: 0n, block: 0n };
  for (const { eventName, args, blockNumber } of logs) {
    const isNew = eventName === "LockCreated";
    if (isNew && args.lockId === newest.id + 1n) newest = { id: args.lockId, block: blockNumber };
    else if (isNew || args.lockId > newest.id) throw new LeftOut(`Lock ${newest.id + 1n} is missing`, newest.block);
  }

  const removed = await tx
    .delete(lockEvents)
    .where(within(lockEvents.blockNumber))
    .returning({ id: lockEvents.lockId });
  const created = logs.flatMap((log) => {
    if (log.eventName !== "LockCreated") return [];
    const a = log.args;
    return {
      id: a.lockId,
      token: lower(a.token),
      creator: lower(a.creator),
      beneficiary: lower(a.beneficiary),
      total: a.total,
      startAt: Number(a.start),
      cliffAt: Number(a.cliff),
      duration: Number(a.duration),
      transferable: a.transferable,
      createdTx: log.transactionHash,
      createdBlock: log.blockNumber,
      createdAt: timeOf(log.blockHash),
    } satisfies typeof locks.$inferInsert;
  });
  // Locks from blocks that no longer exist. All the others go along as one parameter, because there can be more of them
  // than a statement may have parameters.
  const kept = sql.param(created.map(({ id }) => String(id)));
  await tx.delete(locks).where(and(within(locks.createdBlock), sql`${locks.id} <> all(${kept}::bigint[])`));
  for (const part of chunks(created, 2_000)) {
    await tx
      .insert(locks)
      .values(part)
      .onConflictDoUpdate({
        target: locks.id,
        set: {
          token: sql`excluded.token`,
          creator: sql`excluded.creator`,
          total: sql`excluded.total`,
          startAt: sql`excluded.start_at`,
          cliffAt: sql`excluded.cliff_at`,
          duration: sql`excluded.duration`,
          transferable: sql`excluded.transferable`,
          createdTx: sql`excluded.created_tx`,
          createdBlock: sql`excluded.created_block`,
          createdAt: sql`excluded.created_at`,
        },
      });
  }
  const rows = logs.map((log) => ({
    txHash: log.transactionHash,
    logIndex: log.logIndex,
    lockId: log.args.lockId,
    ...describe(log),
    blockNumber: log.blockNumber,
    blockTime: timeOf(log.blockHash),
  }));
  // A transaction can end up in another block. Its row may then still be here, with a block outside this range.
  for (const part of chunks(rows, 2_000)) {
    await tx
      .insert(lockEvents)
      .values(part)
      .onConflictDoUpdate({
        target: [lockEvents.txHash, lockEvents.logIndex],
        set: {
          lockId: sql`excluded.lock_id`,
          kind: sql`excluded.kind`,
          account: sql`excluded.account`,
          amount: sql`excluded.amount`,
          blockNumber: sql`excluded.block_number`,
          blockTime: sql`excluded.block_time`,
        },
      });
  }

  const changed = [...new Set([...removed.map((r) => r.id), ...rows.map((r) => r.lockId)])];
  for (const part of chunks(changed, 10_000)) await derive(tx, part);
}

/** The changing part of a lock always follows from all of its events, so it can't drift away from them. */
async function derive(tx: Queries, ids: readonly bigint[]): Promise<void> {
  const latest = (kinds: readonly LockEventKind[]) => sql`
    from ${lockEvents} e where e.lock_id = ${locks}.id and e.kind in ${kinds}
    order by e.block_number desc, e.log_index desc limit 1`;
  await tx
    .update(locks)
    .set({
      released: sql`(select coalesce(sum(e.amount), 0) from ${lockEvents} e where e.lock_id = ${locks}.id and e.kind = 'released')`,
      beneficiary: sql`(select e.account ${latest(["created", "transferred"])})`,
      // Accepting an offer ends it, and so does an offer to the zero address.
      pendingBeneficiary: sql`(select case when e.kind = 'offered' and e.account <> ${ETH} then e.account end ${latest(["offered", "transferred"])})`,
    })
    .where(inArray(locks.id, [...ids]));
}
