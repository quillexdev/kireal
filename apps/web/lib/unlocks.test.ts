import { describe, expect, it } from "vitest";
import { unlockRows } from "./unlocks";

const DAY = 86_400;
const START = Date.UTC(2026, 11, 23) / 1_000;
const days = (...at: readonly number[]) => at.map((day) => ({ day: START + day * DAY, amount: String(day + 1) }));

describe("unlockRows", () => {
  it("lists a few days one by one, and then their sum", () => {
    expect(unlockRows(days(0, 3, 40))).toEqual([
      { name: "23 Dec 2026", amount: 1n },
      { name: "26 Dec 2026", amount: 4n },
      { name: "1 Feb 2027", amount: 41n },
      { name: "All together", amount: 46n },
    ]);
    expect(unlockRows(days(...Array(14).keys()))).toHaveLength(15);
  });
  it("puts many days together into weeks without losing anything", () => {
    const rows = unlockRows(days(...Array(91).keys()));
    expect(rows).toHaveLength(14);
    expect(rows[0]).toEqual({ name: "23 Dec to 29 Dec 2026", amount: 28n });
    expect(rows[1]?.name).toBe("30 Dec 2026 to 5 Jan 2027");
    expect(rows[12]).toEqual({ name: "17 Mar to 23 Mar 2027", amount: 616n });
    expect(rows[13]).toEqual({ name: "All together", amount: (91n * 92n) / 2n });
  });
  it("counts weeks from the first day, and leaves out the ones without anything", () => {
    const rows = unlockRows(days(2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 60));
    expect(rows.map(({ name }) => name)).toEqual([
      "25 Dec to 31 Dec 2026",
      "1 Jan to 7 Jan 2027",
      "19 Feb to 25 Feb 2027",
      "All together",
    ]);
  });
  it("needs no sum for a single day, and says nothing about nothing", () => {
    expect(unlockRows(days(5))).toEqual([{ name: "28 Dec 2026", amount: 6n }]);
    expect(unlockRows([])).toEqual([]);
  });
});
