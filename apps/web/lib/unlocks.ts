import type { Token } from "./api";
import { dayText } from "./format";

const DAY = 86_400;
const WEEK = 7 * DAY;
/** With more rows than this, nobody sees what matters any more. */
const MOST_DAYS = 14;

export interface UnlockRow {
  readonly name: string;
  readonly amount: bigint;
}

/** "23 Dec to 29 Dec 2026", or with both years if they aren't the same. */
function weekText(start: number): string {
  const [first, last] = [dayText(start), dayText(start + WEEK - DAY)];
  const year = last.slice(-5);
  return `${first.endsWith(year) ? first.slice(0, -5) : first} to ${last}`;
}

/** Day by day if there are only a few days, and otherwise week by week, counted from the first one. The sum comes last. */
export function unlockRows(unlocks: Token["unlocks"]): readonly UnlockRow[] {
  const [first] = unlocks;
  if (!first) return [];
  const isLong = unlocks.length > MOST_DAYS;
  const sums = new Map<number, bigint>();
  let total = 0n;
  for (const { day, amount } of unlocks) {
    const start = isLong ? day - ((day - first.day) % WEEK) : day;
    sums.set(start, (sums.get(start) ?? 0n) + BigInt(amount));
    total += BigInt(amount);
  }
  const rows = [...sums].map(([start, amount]) => ({ name: (isLong ? weekText : dayText)(start), amount }));
  return rows.length > 1 ? [...rows, { name: "All together", amount: total }] : rows;
}
