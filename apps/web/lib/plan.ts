// What the Vesting lab works out from the lines that somebody typed.
import { shortHex, type Unit } from "./format";
import { checkRow, isAddress, isBlank, isSchedule, type Row, readRows, type Schedule } from "./schedules";
import { monthsBetween, spanOf, type Vesting, vestedAt } from "./timeline";

/** The tokens of a plan have no name here. Like most tokens, they have 18 decimals. */
export const TOKENS: Unit = { symbol: null, decimals: 18 };

// A link can say anything, so there is a limit for everything.
export const MAX_ROWS = 200;
const MAX_CELL = 60;
const MOST = 10n ** 36n;
const [FIRST_YEAR, LAST_YEAR] = [2015, 2049];

const mapCells = (row: Row, change: (text: string) => string): Row => ({
  who: change(row.who),
  amount: change(row.amount),
  start: change(row.start),
  cliff: change(row.cliff),
  end: change(row.end),
  transferable: change(row.transferable),
});
/** As much as the page takes. A line that fits stays the same object, so that only changed lines are drawn again. */
export const limited = (rows: readonly Row[]): readonly Row[] =>
  rows.slice(0, MAX_ROWS).map((row) => {
    const { who, amount, start, cliff, end, transferable } = row;
    const fits = [who, amount, start, cliff, end, transferable].every(({ length }) => length <= MAX_CELL);
    return fits ? row : mapCells(row, (text) => text.slice(0, MAX_CELL));
  });

/** The lines that a link brings. Text that is longer than all of them together isn't even looked at. */
export const readPlan = (text: string) =>
  limited(readRows(text.slice(0, MAX_ROWS * MAX_CELL * 7)).filter((row) => !isBlank(row)));

/** Spreadsheets run a cell that begins with one of these signs, and a link can bring any text. After ' it's only text. */
export const withoutFormulas = (rows: readonly Row[]): Row[] =>
  rows.map((row) => mapCells(row, (text) => (/^\s*[=+\-@]/.test(text) ? `'${text}` : text)));

/** The schedule of a line, or what is wrong with it. The words follow "Line 3: ". */
function checkLine(row: Row): Schedule | string {
  // The lab doesn't show the last column, so nobody could put it right here.
  const checked = checkRow({ ...row, transferable: "" }, { decimals: TOKENS.decimals, lockAt: null });
  if (!isSchedule(checked)) return checked;
  if (checked.amount > MOST) return "enter at most 1,000,000,000,000,000,000 tokens.";
  const year = new Date(checked.start * 1_000).getUTCFullYear();
  if (year < FIRST_YEAR || year > LAST_YEAR) return `the start has to be between ${FIRST_YEAR} and ${LAST_YEAR}.`;
  return checked;
}

/** What the lines come to, and what is wrong with the others, by their index. */
export function checkLines(rows: readonly Row[]): { schedules: Schedule[]; problems: Map<number, string> } {
  const schedules: Schedule[] = [];
  const problems = new Map<number, string>();
  for (const [index, row] of rows.entries()) {
    if (isBlank(row)) continue;
    const checked = checkLine(row);
    if (isSchedule(checked)) schedules.push(checked);
    else problems.set(index, checked);
  }
  return { schedules, problems };
}

export interface Group {
  readonly name: string;
  readonly schedules: readonly Schedule[];
}
export const totalOf = (schedules: readonly Vesting[]) => schedules.reduce((sum, { amount }) => sum + amount, 0n);

/** More layers than this can't be told apart. */
const MAX_GROUPS = 5;
/** One group for each name, in the order of the lines. If there are too many, the smallest ones become one group. */
export function groupsOf(schedules: readonly Schedule[]): Group[] {
  const byName = new Map<string, Schedule[]>();
  for (const schedule of schedules) {
    const key = schedule.who.toLowerCase();
    const same = byName.get(key);
    if (same) same.push(schedule);
    else byName.set(key, [schedule]);
  }
  const groups = [...byName.values()].map((same) => ({
    name: same[0]?.who ?? "",
    schedules: same,
    all: totalOf(same),
  }));
  if (groups.length <= MAX_GROUPS) return groups;
  const bySize = groups.toSorted((a, b) => (a.all === b.all ? 0 : a.all > b.all ? -1 : 1));
  const large = new Set(bySize.slice(0, MAX_GROUPS - 1));
  const small = groups.filter((group) => !large.has(group));
  return [
    ...groups.filter((group) => large.has(group)),
    { name: `${small.length} others`, schedules: small.flatMap((group) => group.schedules) },
  ];
}

const MAX_TITLE = 20;
function shortName(name: string): string {
  if (isAddress(name)) return shortHex(name);
  const letters = Array.from(name);
  return letters.length > MAX_TITLE ? `${letters.slice(0, MAX_TITLE - 1).join("")}…` : name;
}
/** Names for the layers of the chart and the columns of the table. They're short, and no two are the same. */
export function titlesOf(groups: readonly Group[], taken: readonly string[]): string[] {
  const used = new Set(taken);
  return groups.map(({ name }) => {
    const short = shortName(name);
    let title = short;
    for (let n = 2; used.has(title); n++) title = `${short} (${n})`;
    used.add(title);
    return title;
  });
}

interface Highlights {
  /** Nothing is unlocked before this moment. */
  readonly first: number;
  readonly last: number;
  /** The most that unlocks in one moment. That only happens at a cliff. */
  readonly jump: { readonly time: number; readonly amount: bigint } | null;
}
export function highlightsOf(schedules: readonly Vesting[]): Highlights {
  const jumps = new Map<number, bigint>();
  for (const schedule of schedules) {
    if (schedule.cliff > schedule.start)
      jumps.set(schedule.cliff, (jumps.get(schedule.cliff) ?? 0n) + vestedAt(schedule, schedule.cliff));
  }
  let jump: Highlights["jump"] = null;
  for (const [time, amount] of [...jumps].sort(([a], [b]) => a - b))
    if (amount > (jump?.amount ?? 0n)) jump = { time, amount };
  return { first: Math.min(...schedules.map(({ cliff }) => cliff)), last: spanOf(schedules).to, jump };
}

export interface Month {
  /** The first moment after it. */
  readonly end: number;
  /** What unlocks during the month, for each group. */
  readonly amounts: readonly bigint[];
  readonly all: bigint;
  /** What is unlocked when it ends. */
  readonly soFar: bigint;
}
/** A cliff on the first day of a month belongs to that month, and not to the one that ends there. */
const vestedBefore = (schedule: Vesting, time: number) => (time > schedule.cliff ? vestedAt(schedule, time) : 0n);
const add = (a: bigint, b: bigint) => a + b;

/** The first `most` months from the first unlock on, and how many there are until everything is unlocked. */
export function monthsOf(groups: readonly Group[], most: number): { months: Month[]; count: number } {
  const schedules = groups.flatMap((group) => group.schedules);
  const { first, last } = highlightsOf(schedules);
  const ends = monthsBetween(first, schedules.some(({ cliff }) => cliff === last) ? last + 1 : last);
  let before = groups.map(() => 0n);
  const months = ends.slice(0, most).map((end): Month => {
    const now = groups.map((group) => group.schedules.map((one) => vestedBefore(one, end)).reduce(add, 0n));
    const amounts = now.map((amount, index) => amount - (before[index] ?? 0n));
    before = now;
    return { end, amounts, all: amounts.reduce(add, 0n), soFar: now.reduce(add, 0n) };
  });
  return { months, count: ends.length };
}
