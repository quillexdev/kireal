import { formatUnits } from "@kireal/engine/format";
import { parseAmount } from "./parse";

/** One line of a table of schedules, as somebody typed it. */
export interface Row {
  /** An address for a lock. In the Vesting lab it can be any name. */
  readonly who: string;
  readonly amount: string;
  readonly start: string;
  readonly cliff: string;
  readonly end: string;
  readonly transferable: string;
}
export const EMPTY_ROW: Row = { who: "", amount: "", start: "", cliff: "", end: "", transferable: "" };
/** The columns of a file, in this order (docs/08 section 6). */
export const COLUMNS = ["beneficiary", "amount", "start", "cliff", "end", "transferable"] as const;
const FIELDS = ["who", "amount", "start", "cliff", "end", "transferable"] as const;

/** Times are in Unix seconds, and the cliff is a moment, not a duration. */
export interface Schedule {
  readonly who: string;
  readonly amount: bigint;
  readonly start: number;
  readonly cliff: number;
  readonly end: number;
  readonly transferable: boolean;
}

const HOUR = 3_600;
const DAY = 86_400;
/** The same limits as in KirealLocks. */
export const LIMITS = {
  minDuration: HOUR,
  maxDuration: 3_650 * DAY,
  maxPast: 365 * DAY,
  maxFuture: 3_650 * DAY,
} as const;
/** Schedules in one transaction. */
export const MAX_BATCH = 100;

export const isBlank = (row: Row) => FIELDS.every((field) => row[field].trim() === "");
export const isAddress = (text: string) => /^0x[0-9a-f]{40}$/i.test(text.trim());

/** Splits one line of a CSV file. Cells may stand in quotes. */
function cellsOf(line: string, separator: string): string[] {
  const cells: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const char = line[i] as string;
    if (quoted && char === '"' && line[i + 1] === '"') {
      cell += '"';
      i++;
    } else if (char === '"') quoted = !quoted;
    else if (char === separator && !quoted) {
      cells.push(cell.trim());
      cell = "";
    } else cell += char;
  }
  return [...cells, cell.trim()];
}

/** Reads lines that were pasted from a spreadsheet or come from a file. Empty lines and a line of titles are left out. */
export function readRows(text: string): Row[] {
  const lines = text
    .replace(/^\uFEFF/, "")
    .split(/\r\n|\r|\n/)
    .filter((line) => line.trim() !== "");
  const [first = ""] = lines;
  const separator = first.includes("\t") ? "\t" : first.includes(";") ? ";" : ",";
  const rows = lines.map((line) => cellsOf(line, separator));
  const [titles = []] = rows;
  const hasTitles = titles.some((title) => /^(amount|start|cliff|end)$/i.test(title));
  return (hasTitles ? rows.slice(1) : rows).map((cells) => {
    const [who = "", amount = "", start = "", cliff = "", end = "", transferable = ""] = cells;
    return { who, amount, start, cliff, end, transferable };
  });
}

export function writeRows(rows: readonly Row[]): string {
  const cell = (text: string) => (/[",;\n\t]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text);
  const lines = rows.map((row) => FIELDS.map((field) => cell(row[field].trim())).join(","));
  return `${[COLUMNS.join(","), ...lines].join("\n")}\n`;
}

/** A date such as 2027-01-31, with or without a time. Always UTC. Null if it isn't one. */
export function readTime(text: string): number | null {
  const plain = text.trim();
  if (/^\d{9,11}$/.test(plain)) return Number(plain);
  const match = /^(\d{4})-(\d{1,2})-(\d{1,2})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?)?(?: ?(?:Z|UTC))?$/i.exec(
    plain,
  );
  if (!match) return null;
  const [year = 0, month = 0, day = 0, hour = 0, minute = 0, second = 0] = match
    .slice(1)
    .map((part) => Number(part ?? 0));
  const time = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
  const isReal =
    time.getUTCMonth() === month - 1 && time.getUTCDate() === day && hour < 24 && minute < 60 && second < 60;
  return isReal ? time.getTime() / 1_000 : null;
}
/** The shortest text that `readTime` reads back as the same moment. */
export function writeTime(seconds: number): string {
  const text = new Date(seconds * 1_000).toISOString();
  if (seconds % DAY === 0) return text.slice(0, 10);
  return `${text.slice(0, 10)} ${text.slice(11, seconds % 60 === 0 ? 16 : 19)}`;
}
export const rowOf = (schedule: Schedule, decimals: number): Row => ({
  who: schedule.who,
  amount: formatUnits(schedule.amount, decimals),
  start: writeTime(schedule.start),
  cliff: writeTime(schedule.cliff),
  end: writeTime(schedule.end),
  transferable: schedule.transferable ? "yes" : "no",
});

export interface RowRules {
  readonly decimals: number;
  /** Set for locks: the beneficiary has to be an address, and the contract's limits count from this time. */
  readonly lockAt: number | null;
}
/** The schedule that a line describes, or what is wrong with it. The words follow "Line 3: ". */
export function checkRow(row: Row, { decimals, lockAt }: RowRules): Schedule | string {
  const who = row.who.trim();
  if (lockAt !== null && !isAddress(who)) return "enter the address of the beneficiary.";
  if (lockAt !== null && /^0x0{40}$/.test(who)) return "nobody could ever receive tokens at this address.";
  if (who === "") return "enter a name.";
  const amount = parseAmount(row.amount, decimals);
  if (amount === null) return `enter an amount, with at most ${decimals} decimals.`;
  if (amount === 0n) return "enter an amount above zero.";
  const start = readTime(row.start);
  if (start === null) return "enter the start as 2027-01-31 or 2027-01-31 15:00.";
  const end = readTime(row.end);
  if (end === null) return "enter the end as 2028-01-31 or 2028-01-31 15:00.";
  const cliff = row.cliff.trim() === "" ? start : readTime(row.cliff);
  if (cliff === null) return "enter the cliff as 2027-07-31, or leave it empty.";
  if (end - start < LIMITS.minDuration) return "the end has to be at least an hour after the start.";
  if (end - start > LIMITS.maxDuration) return "the end can't be more than 3,650 days after the start.";
  if (cliff < start || cliff > end) return "the cliff has to be between the start and the end.";
  if (lockAt !== null && start < lockAt - LIMITS.maxPast) return "the start can't be more than a year ago.";
  if (lockAt !== null && start > lockAt + LIMITS.maxFuture) return "the start can't be more than 3,650 days from now.";
  const answer = row.transferable.trim().toLowerCase();
  if (!["", "yes", "no", "y", "n", "true", "false", "1", "0"].includes(answer))
    return "use yes or no for transferable.";
  const transferable = ["yes", "y", "true", "1"].includes(answer);
  return { who: lockAt === null ? who : who.toLowerCase(), amount, start, cliff, end, transferable };
}
export const isSchedule = (checked: Schedule | string): checked is Schedule => typeof checked !== "string";
