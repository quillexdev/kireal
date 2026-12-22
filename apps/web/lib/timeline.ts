import { vested } from "@kireal/engine";
import { dayText, momentText, monthText } from "./format";

/** The part of a schedule that decides how much is free at a time. */
export interface Vesting {
  readonly amount: bigint;
  readonly start: number;
  readonly cliff: number;
  readonly end: number;
}
/** The same function as in the contract. */
export const vestedAt = ({ amount, start, cliff, end }: Vesting, time: number): bigint =>
  vested(amount, BigInt(start), BigInt(cliff), BigInt(end - start), BigInt(Math.max(0, Math.floor(time))));

export function spanOf(schedules: readonly Vesting[]): { from: number; to: number } {
  return {
    from: Math.min(...schedules.map(({ start }) => start)),
    to: Math.max(...schedules.map(({ end }) => end)),
  };
}

/** Every moment where the sum of some schedules changes its direction. A cliff counts twice, because the sum jumps there. */
export function bendsOf(schedules: readonly Vesting[], from: number, to: number): number[] {
  const moments = schedules.flatMap(({ start, cliff, end }) =>
    cliff > start ? [start, cliff - 1, cliff, end] : [start, end],
  );
  return [...new Set([from, ...moments, to])].filter((time) => time >= from && time <= to).sort((a, b) => a - b);
}

const HOUR = 3_600;
const DAY = 86_400;
/** Steps in seconds, and after them steps in months. */
const SECONDS = [HOUR, 3 * HOUR, 6 * HOUR, 12 * HOUR, DAY, 2 * DAY, 7 * DAY, 14 * DAY];
const MONTHS = [1, 2, 3, 6, 12, 24, 60];

/** Dates for the axis of a chart, at most `most` of them, on round moments in UTC. */
export function datesBetween(from: number, to: number, most = 6): { time: number; text: string }[] {
  const span = Math.max(1, to - from);
  const step = SECONDS.find((seconds) => span / seconds <= most - 1);
  if (step) {
    const times: number[] = [];
    for (let time = Math.ceil(from / step) * step; time <= to; time += step) times.push(time);
    return times.map((time) => ({
      time,
      text:
        step < DAY
          ? momentText(time)
              .replace(/ \d{4},/, ",")
              .replace(" UTC", "")
          : dayText(time),
    }));
  }
  const months = MONTHS.find((count) => span / (count * 30.4 * DAY) <= most - 1) ?? 120;
  const first = new Date(from * 1_000);
  const times: number[] = [];
  // Counting from January keeps quarters and years where people expect them.
  let month = Math.ceil((first.getUTCFullYear() * 12 + first.getUTCMonth()) / months) * months;
  for (;;) {
    const time = Date.UTC(Math.floor(month / 12), month % 12, 1) / 1_000;
    if (time > to) break;
    if (time >= from) times.push(time);
    month += months;
  }
  return times.map((time) => ({ time, text: monthText(time) }));
}

/** The first moment of every month from the one after `from` until everything is free. */
export function monthsBetween(from: number, to: number): number[] {
  const first = new Date(from * 1_000);
  const times: number[] = [];
  for (let month = first.getUTCMonth() + 1; ; month++) {
    const time = Date.UTC(first.getUTCFullYear(), month, 1) / 1_000;
    times.push(time);
    if (time >= to) return times;
  }
}
