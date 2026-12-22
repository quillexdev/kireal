import { describe, expect, it } from "vitest";
import { checkRow, type Row, readRows, readTime, rowOf, writeRows, writeTime } from "./schedules";

const NOW = Date.UTC(2027, 0, 15) / 1_000;
const WHO = "0x00000000000000000000000000000000000000AA";
const row = (change: Partial<Row> = {}): Row => ({
  who: WHO,
  amount: "1000",
  start: "2027-01-31",
  cliff: "2027-07-31",
  end: "2029-01-31",
  transferable: "yes",
  ...change,
});
const check = (change: Partial<Row>, lockAt: number | null = NOW, decimals = 18) =>
  checkRow(row(change), { decimals, lockAt });

describe("readRows", () => {
  it("reads a file with titles, quotes and empty lines", () => {
    const text = `beneficiary,amount,start,cliff,end,transferable\r\n${WHO},"1,000.5",2027-01-31,,2028-01-31,no\r\n\r\n`;
    expect(readRows(text)).toEqual([
      { who: WHO, amount: "1,000.5", start: "2027-01-31", cliff: "", end: "2028-01-31", transferable: "no" },
    ]);
  });
  it("reads what a spreadsheet puts on the clipboard", () => {
    expect(
      readRows(`${WHO}\t5\t2027-01-31\t2027-02-28\t2028-01-31\tyes\n${WHO}\t6\t2027-01-31\t\t2028-01-31`),
    ).toHaveLength(2);
    expect(readRows("Team;5;2027-01-31;;2028-01-31;no")[0]).toMatchObject({
      who: "Team",
      amount: "5",
      end: "2028-01-31",
    });
  });
  it("gives back what writeRows wrote", () => {
    const rows = [row({ who: 'Team "A", early', amount: "1.5" }), row()];
    expect(readRows(writeRows(rows))).toEqual(rows);
  });
});

describe("times", () => {
  it("are read in UTC, with or without a time", () => {
    expect(readTime("2027-01-31")).toBe(Date.UTC(2027, 0, 31) / 1_000);
    expect(readTime("2027-01-31 15:04")).toBe(Date.UTC(2027, 0, 31, 15, 4) / 1_000);
    expect(readTime("2027-1-3T05:04:09.000Z")).toBe(Date.UTC(2027, 0, 3, 5, 4, 9) / 1_000);
    expect(readTime("1800000000")).toBe(1_800_000_000);
  });
  it("must exist in a calendar", () => {
    for (const wrong of [
      "2027-02-29",
      "2027-13-01",
      "2027-01-31 24:00",
      "2027-01-31 10:60",
      "31/01/2027",
      "soon",
      "",
    ]) {
      expect(readTime(wrong), wrong).toBeNull();
    }
    expect(readTime("2028-02-29")).not.toBeNull();
  });
  it("survive being written and read again", () => {
    for (const time of [NOW, NOW + 60, NOW + 61]) expect(readTime(writeTime(time))).toBe(time);
    expect(writeTime(NOW)).toBe("2027-01-15");
  });
});

describe("checkRow", () => {
  it("turns a line into a schedule", () => {
    expect(check({})).toEqual({
      who: WHO.toLowerCase(),
      amount: 1000n * 10n ** 18n,
      start: readTime("2027-01-31"),
      cliff: readTime("2027-07-31"),
      end: readTime("2029-01-31"),
      transferable: true,
    });
  });
  it("puts the cliff at the start if there is none", () => {
    expect(check({ cliff: " " })).toMatchObject({ cliff: readTime("2027-01-31") });
  });
  it("can give back the line of a schedule", () => {
    const schedule = check({ amount: "12.25" });
    if (typeof schedule === "string") throw new Error(schedule);
    expect(checkRow(rowOf(schedule, 18), { decimals: 18, lockAt: NOW })).toEqual(schedule);
  });
  it("accepts names only where nothing is locked", () => {
    expect(check({ who: "Team" })).toBe("enter the address of the beneficiary.");
    expect(check({ who: "Team" }, null)).toMatchObject({ who: "Team" });
    expect(check({ who: `0x${"0".repeat(40)}` })).toMatch(/nobody/);
  });
  it.each([
    [{ amount: "" }, /enter an amount/],
    [{ amount: "abc" }, /enter an amount/],
    [{ amount: "-5" }, /enter an amount/],
    [{ amount: "0" }, /above zero/],
    [{ start: "tomorrow" }, /enter the start/],
    [{ end: "2028" }, /enter the end/],
    [{ cliff: "never" }, /enter the cliff/],
    [{ cliff: "2027-01-30" }, /between the start and the end/],
    [{ cliff: "2029-02-01" }, /between the start and the end/],
    [{ end: "2027-01-31 00:59", cliff: "" }, /at least an hour/],
    [{ end: "2026-01-01" }, /at least an hour/],
    [{ end: "2037-01-29" }, /3,650 days after the start/],
    [{ start: "2026-01-14", cliff: "" }, /more than a year ago/],
    [{ start: "2037-01-13", cliff: "", end: "2038-01-13" }, /3,650 days from now/],
    [{ transferable: "maybe" }, /yes or no/],
  ] as const)("refuses %j", (change, reason) => {
    expect(check(change)).toMatch(reason);
  });
  it("allows exactly what the contract allows", () => {
    expect(check({ start: "2026-01-15", cliff: "" })).toMatchObject({ start: NOW - 365 * 86_400 });
    expect(check({ end: "2037-01-28" })).toMatchObject({ amount: 1000n * 10n ** 18n });
    expect(check({ end: "2027-01-31 01:00", cliff: "" })).toMatchObject({ transferable: true });
    expect(check({ cliff: "2029-01-31" })).toMatchObject({ cliff: readTime("2029-01-31") });
  });
  it("counts decimals like the token does", () => {
    expect(check({ amount: "1.234567" }, NOW, 6)).toMatchObject({ amount: 1_234_567n });
    expect(check({ amount: "1.2345678" }, NOW, 6)).toMatch(/at most 6 decimals/);
  });
});
