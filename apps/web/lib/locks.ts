import type { Lock, LockDetail, LockFilter, Page, TokenRef } from "./api";
import { amountText, type Unit } from "./format";
import { type Vesting, vestedAt } from "./timeline";

/** What amounts of a locked token are counted in. A token that can't be read any more only leaves its smallest unit. */
export const unitOf = ({ symbol, decimals }: TokenRef): Unit =>
  decimals === null ? { symbol: "units", decimals: 0 } : { symbol, decimals };
export const lockTitle = ({ id, token, total }: Lock) => `Lock ${id}: ${amountText(BigInt(total), unitOf(token))}`;

export const vestingOf = ({ total, start, cliff, end }: Lock): Vesting => ({
  amount: BigInt(total),
  start,
  cliff,
  end,
});
/** How a lock's tokens are split at a time. */
export function amountsAt(lock: Lock, time: number) {
  const [total, released, due] = [BigInt(lock.total), BigInt(lock.released), vestedAt(vestingOf(lock), time)];
  // The time here can be a few seconds behind the block that released something.
  const vested = due > released ? due : released;
  return { total, released, vested, locked: total - vested, ready: vested - released };
}
/** Between the cliff and the last release there is always something to release, or there will be soon. */
export const isReleasing = ({ cliff, total, released }: Lock, time: number) => time >= cliff && released !== total;

/** Locks in a list, before somebody asks for more. On a phone each of them takes a third of the screen. */
export const LOCKS_SHOWN = 15;
/** The longest text that the API searches for. */
export const MAX_SEARCH = 100;

export interface LockPage {
  readonly items: readonly Lock[];
  /** What to ask for the locks after these. Null if there are none. */
  readonly next: LockQuestion | null;
}
export interface LockQuestion {
  readonly filters: readonly LockFilter[];
  readonly cursor: string | null;
}
/**
 * Several lists of locks as one, the newest first. A list that goes on can still have locks between those of the
 * others, so nothing below its end is shown yet.
 */
export function mergeLocks(lists: readonly { readonly filter: LockFilter; readonly page: Page<Lock> }[]): LockPage {
  const ends = lists.flatMap(({ page: { nextCursor } }) => (nextCursor === null ? [] : [BigInt(nextCursor)]));
  const [floor = 0n] = ends.sort((a, b) => (a < b ? 1 : -1));
  const isLater = ({ id }: Lock) => BigInt(id) < floor;
  const locks = new Map(lists.flatMap(({ page }) => page.items.map((lock) => [lock.id, lock] as const)));
  return {
    items: [...locks.values()].filter((lock) => !isLater(lock)).sort((a, b) => (BigInt(a.id) < BigInt(b.id) ? 1 : -1)),
    next:
      ends.length === 0
        ? null
        : {
            filters: lists
              .filter(({ page }) => page.nextCursor !== null || page.items.some(isLater))
              .map(({ filter }) => filter),
            cursor: String(floor),
          },
  };
}

export type LockEvent = LockDetail["events"][number];
const NOBODY = `0x${"0".repeat(40)}`;
export const isNobody = (address: string) => address === NOBODY;

function apply(lock: LockDetail, event: LockEvent): LockDetail {
  const next = { ...lock, events: [event, ...lock.events], eventCount: lock.eventCount + 1 };
  if (event.kind === "released") next.released = String(BigInt(lock.released) + BigInt(event.amount ?? 0));
  if (event.kind === "offered") next.pendingBeneficiary = isNobody(event.account) ? null : event.account;
  if (event.kind === "transferred") {
    next.beneficiary = event.account;
    next.pendingBeneficiary = null;
  }
  return next;
}
/** The events that the index hasn't read yet. */
export const missingIn = (lock: LockDetail, recent: readonly LockEvent[]) =>
  recent.filter(({ tx }) => !lock.events.some((known) => known.tx === tx));
/** A lock as it stands after transactions that the index may not have read yet, the oldest first. */
export const withEvents = (lock: LockDetail, recent: readonly LockEvent[]) =>
  missingIn(lock, recent).reduce(apply, lock);
