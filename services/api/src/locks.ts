import { type Database, locks, type tokens } from "@kireal/db";
import { type Address, vested } from "@kireal/engine";
import { type SQL, sql } from "drizzle-orm";
import { unix } from "./report.ts";
import type { Lock, Token } from "./schemas.ts";

/** How much of a lock has vested at a time. The same as `vested` in the engine and in KirealLocks. */
const vestedAt = (time: SQL | number) => sql`case
  when ${time} < ${locks.cliffAt} or ${time} < ${locks.startAt} then 0
  when ${time} - ${locks.startAt} >= ${locks.duration} then ${locks.total}
  else div(${locks.total} * (${time} - ${locks.startAt}), ${locks.duration}) end`;

/** All locks of a token together. */
export async function lockTotals(db: Database, token: Address, now: number): Promise<Token["locks"]> {
  const { rows } = await db.execute<Token["locks"]>(sql`
    select count(*)::int as count, (count(*) filter (where ${locks.released} < ${locks.total}))::int as active,
      coalesce(sum(${locks.total}), 0)::text as total, coalesce(sum(${vestedAt(now)}), 0)::text as vested,
      coalesce(sum(${locks.released}), 0)::text as released
    from ${locks} where ${locks.token} = ${token}`);
  return rows[0] as Token["locks"];
}

const DAY = 86_400;
const WINDOW_DAYS = 90;

/** What vests on each UTC day from now until 90 days from now. */
export async function unlocksAhead(db: Database, token: Address, now: number): Promise<Token["unlocks"]> {
  const end = now + WINDOW_DAYS * DAY;
  const from = sql`greatest(days.day, ${now}::bigint)`;
  const to = sql`least(days.day + ${DAY}, ${end}::bigint)`;
  const { rows } = await db.execute<{ day: string; amount: string }>(sql`
    select days.day, sum(${vestedAt(to)} - ${vestedAt(from)})::text as amount
    from generate_series(${now - (now % DAY)}::bigint, ${end - 1}::bigint, ${DAY}::bigint) as days (day)
    join ${locks} on ${locks.token} = ${token}
      and ${locks.startAt} + ${locks.duration} >= ${from} and ${locks.startAt} <= ${to}
    group by days.day having sum(${vestedAt(to)} - ${vestedAt(from)}) > 0
    order by days.day`);
  return rows.map(({ day, amount }) => ({ day: Number(day), amount }));
}

type LockRow = typeof locks.$inferSelect;
type TokenRow = Pick<typeof tokens.$inferSelect, "symbol" | "name" | "decimals">;

export function describeLock(lock: LockRow, token: TokenRow | null, now: number): Lock {
  const { total, startAt: start, cliffAt: cliff, duration } = lock;
  return {
    id: String(lock.id),
    token: {
      address: lock.token,
      symbol: token?.symbol ?? null,
      name: token?.name ?? null,
      decimals: token?.decimals ?? null,
    },
    creator: lock.creator,
    beneficiary: lock.beneficiary,
    pendingBeneficiary: lock.pendingBeneficiary,
    total: String(total),
    released: String(lock.released),
    vested: String(vested(total, BigInt(start), BigInt(cliff), BigInt(duration), BigInt(now))),
    start,
    cliff,
    duration,
    end: start + duration,
    transferable: lock.transferable,
    createdAt: unix(lock.createdAt),
    createdTx: lock.createdTx,
    asOf: now,
  };
}
