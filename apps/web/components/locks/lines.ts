import type { Config } from "../../lib/api";
import { countText } from "../../lib/format";
import { checkRow, isBlank, isSchedule, LIMITS, MAX_BATCH, type Row, type Schedule } from "../../lib/schedules";

/** A signature can take a while, and the block that has the transaction decides whether a start is too old. */
const SIGNING_TIME = 600;

interface LineRules {
  readonly decimals: number;
  readonly now: number;
  readonly token: string;
  /** The address of KirealLocks. */
  readonly contract: string;
  /** Whether the checksum of an address is wrong. It needs a hash function, and the page has that a little later. */
  readonly isMistyped: (address: string) => boolean;
}
/** The lock that a line describes, or what is wrong with it. The words follow "Line 3: ". */
export function checkLine(row: Row, { decimals, now, token, contract, isMistyped }: LineRules): Schedule | string {
  const schedule = checkRow(row, { decimals, lockAt: now });
  if (typeof schedule === "string") return schedule;
  if (isMistyped(row.who)) return "this address has a typo. Copy it again.";
  if (schedule.who === contract) return "this is the lock contract's own address.";
  if (schedule.who === token.toLowerCase()) return "this is the address of the token, not of a wallet.";
  if (schedule.start < now + SIGNING_TIME - LIMITS.maxPast) return "the start can't be more than a year ago.";
  return schedule;
}

/** A line that can become a lock. */
export interface ReadyLine {
  /** Its number, as whoever filled it in sees it. Blank lines count too. */
  readonly line: number;
  readonly row: Row;
  readonly schedule: Schedule;
}
/** The lines that can become locks, and what is wrong with the others, by their index. */
export function checkLines(rows: readonly Row[], firstLine: number, rules: LineRules) {
  const lines: ReadyLine[] = [];
  const problems = new Map<number, string>();
  for (const [index, row] of rows.entries()) {
    if (isBlank(row)) continue;
    const schedule = checkLine(row, rules);
    if (isSchedule(schedule)) lines.push({ line: firstLine + index, row, schedule });
    else problems.set(index, schedule);
  }
  return { lines, problems };
}

const MAX_NAMED = 3;
const LIST = new Intl.ListFormat("en-GB");
/** "line 3", "lines 3, 5 and 9", or "lines 3, 5, 9 and 12 more". */
export function linesText(numbers: readonly number[]): string {
  const named = numbers.slice(0, MAX_NAMED).map(String);
  const others = numbers.length - named.length;
  return `line${numbers.length === 1 ? "" : "s"} ${LIST.format(others > 0 ? [...named, `${countText(others)} more`] : named)}`;
}

const CAREFUL_BATCH = 25;
const CAREFUL_TIME = 30 * 86_400;
/** Locks in one transaction. In the first 30 days on mainnet it's fewer (docs/13 section 5). */
export function batchSizeOf({ env, locksOpenSince }: Pick<Config, "env" | "locksOpenSince">, now: number): number {
  const isNew = !locksOpenSince || now - locksOpenSince < CAREFUL_TIME;
  return env === "production" && isNew ? CAREFUL_BATCH : MAX_BATCH;
}
export function batchesOf<T>(items: readonly T[], size: number): T[][] {
  return Array.from({ length: Math.ceil(items.length / size) }, (_, i) => items.slice(i * size, (i + 1) * size));
}
