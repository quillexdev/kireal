import { describe, expect, it } from "vitest";
import { bendsOf, datesBetween, monthsBetween, spanOf, vestedAt } from "./timeline";

const day = (year: number, month: number, date = 1) => Date.UTC(year, month - 1, date) / 1_000;
const schedule = { amount: 1_000n, start: day(2027, 1), cliff: day(2027, 7), end: day(2028, 1) };

describe("vestedAt", () => {
  it("jumps at the cliff and is complete at the end", () => {
    expect(vestedAt(schedule, schedule.cliff - 1)).toBe(0n);
    expect(vestedAt(schedule, schedule.cliff)).toBe((1_000n * 181n) / 365n);
    expect(vestedAt(schedule, schedule.end)).toBe(1_000n);
  });
});

describe("bendsOf", () => {
  it("has a point right before each jump", () => {
    const { from, to } = spanOf([schedule]);
    expect(bendsOf([schedule], from, to)).toEqual([schedule.start, schedule.cliff - 1, schedule.cliff, schedule.end]);
  });
});

describe("datesBetween", () => {
  it("chooses round moments", () => {
    expect(datesBetween(day(2027, 1, 15), day(2029, 6)).map(({ text }) => text)).toEqual([
      "Jul 2027",
      "Jan 2028",
      "Jul 2028",
      "Jan 2029",
    ]);
    expect(datesBetween(day(2027, 1), day(2027, 1) + 7_200).map(({ text }) => text)).toEqual([
      "1 Jan, 00:00",
      "1 Jan, 01:00",
      "1 Jan, 02:00",
    ]);
    expect(datesBetween(day(2027, 1), day(2027, 1, 5))).toHaveLength(5);
  });
  it("never gives too many of them", () => {
    for (let days = 0.05; days < 3_700; days *= 1.3) {
      const dates = datesBetween(day(2027, 3, 7), day(2027, 3, 7) + days * 86_400);
      expect(dates.length, `${days} days`).toBeLessThanOrEqual(7);
    }
  });
});

describe("monthsBetween", () => {
  it("ends with the first month in which everything is free", () => {
    expect(monthsBetween(day(2027, 11, 20), day(2028, 2, 10))).toEqual([
      day(2027, 12),
      day(2028, 1),
      day(2028, 2),
      day(2028, 3),
    ]);
    expect(monthsBetween(day(2027, 11), day(2027, 12))).toEqual([day(2027, 12)]);
  });
});
