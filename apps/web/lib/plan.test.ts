import { describe, expect, it } from "vitest";
import { random } from "../../../engine/vectors/random.mjs";
import {
  checkLines,
  type Group,
  groupsOf,
  highlightsOf,
  limited,
  MAX_ROWS,
  monthsOf,
  readPlan,
  titlesOf,
  totalOf,
  withoutFormulas,
} from "./plan";
import { EMPTY_ROW, type Row, readRows, readTime, type Schedule, writeRows } from "./schedules";
import { vestedAt } from "./timeline";

const E18 = 10n ** 18n;
const row = (who: string, amount: string, start: string, cliff: string, end: string): Row => ({
  ...EMPTY_ROW,
  ...{ who, amount, start, cliff, end },
});
function schedule(...cells: Parameters<typeof row>): Schedule {
  const { schedules, problems } = checkLines([row(...cells)]);
  if (!schedules[0]) throw new Error(problems.get(0));
  return schedules[0];
}
const time = (text: string) => readTime(text) as number;
const TEAM = schedule("Team", "365000", "2027-01-01", "2027-07-01", "2028-01-01");
const SEED = schedule("Seed", "36500", "2027-01-01", "", "2028-01-01");

describe("limited", () => {
  it("keeps lines that fit as they are", () => {
    const rows = [row("Team", "1", "", "", ""), EMPTY_ROW];
    const kept = limited(rows);
    expect(kept[0]).toBe(rows[0]);
    expect(kept[1]).toBe(rows[1]);
  });
  it("cuts what is too long", () => {
    const kept = limited(Array.from({ length: 5_000 }, () => row("x".repeat(9_999), "1".repeat(9_999), "", "", "")));
    expect(kept).toHaveLength(MAX_ROWS);
    expect(kept[0]?.who).toHaveLength(60);
    expect(kept[0]?.amount).toHaveLength(60);
  });
});

describe("readPlan", () => {
  it("reads what writeRows writes", () => {
    const rows = [row('Team, "A"', "1", "2027-01-01", "", "2028-01-01"), row("é", "x", "", "", "")];
    expect(readPlan(writeRows(rows))).toEqual(rows);
    const long = (char: string) => char.repeat(60);
    const longest = Array.from({ length: MAX_ROWS }, () => row(long("a"), long("1"), long("b"), long("c"), long("d")));
    expect(readPlan(writeRows(longest))).toEqual(longest);
  });
  it("survives anything else", () => {
    expect(readPlan("")).toEqual([]);
    expect(readPlan(",\n".repeat(1_000_000))).toEqual([]);
    expect(readPlan("x\n".repeat(1_000_000))).toHaveLength(MAX_ROWS);
    expect(readPlan(`"${"x".repeat(1_000_000)}`)[0]?.who).toHaveLength(60);
  });
});

describe("checkLines", () => {
  it("takes any name, and an empty cliff", () => {
    expect(SEED).toMatchObject({ who: "Seed", amount: 36_500n * E18, cliff: time("2027-01-01") });
  });
  it.each([
    [row("", "1", "2027-01-01", "", "2028-01-01"), /enter a name/],
    [
      row("A", "1000000000000000001", "2027-01-01", "", "2028-01-01"),
      /^enter at most 1,000,000,000,000,000,000 tokens/,
    ],
    [row("A", "1", "2014-12-31", "", "2016-01-01"), /between 2015 and 2049/],
    [row("A", "1", "0001-01-01", "", "0002-01-01"), /between 2015 and 2049/],
    [row("A", "1", "2050-01-01", "", "2051-01-01"), /between 2015 and 2049/],
    [row("A", "1", "99999999999", "", "99999999999"), /at least an hour/],
  ])("refuses %j", (line, reason) => {
    const { schedules, problems } = checkLines([EMPTY_ROW, line]);
    expect(schedules).toEqual([]);
    expect(problems.get(1)).toMatch(reason);
  });
  it("leaves out blank lines, and doesn't ask about a column that nobody sees", () => {
    const line = row("Team", "1", "2027-01-01", "", "2028-01-01");
    const { schedules, problems } = checkLines([EMPTY_ROW, { ...line, transferable: "maybe" }, line, EMPTY_ROW]);
    expect(schedules).toHaveLength(2);
    expect(problems.size).toBe(0);
  });
});

describe("withoutFormulas", () => {
  it("turns formulas into text, and leaves everything else alone", () => {
    const rows = [row('=HYPERLINK("https://x")', "-5", " @a", "", "2028-01-01"), row("Team - A", "5", "", "", "")];
    expect(withoutFormulas(rows)).toEqual([
      row('\'=HYPERLINK("https://x")', "'-5", "' @a", "", "2028-01-01"),
      row("Team - A", "5", "", "", ""),
    ]);
    expect(readRows(writeRows(withoutFormulas(rows)))[0]?.who).toBe('\'=HYPERLINK("https://x")');
  });
});

describe("groupsOf", () => {
  const named = (who: string, amount: string) => schedule(who, amount, "2027-01-01", "", "2028-01-01");
  it("puts the same name together, however it's written", () => {
    const groups = groupsOf([named("Team", "5"), named("Seed", "7"), named("team", "1")]);
    expect(groups.map(({ name, schedules }) => [name, totalOf(schedules)])).toEqual([
      ["Team", 6n * E18],
      ["Seed", 7n * E18],
    ]);
  });
  it("puts the smallest ones together if there are too many", () => {
    const groups = groupsOf(["3", "9", "1", "8", "7", "2", "6"].map((amount) => named(`N${amount}`, amount)));
    expect(groups.map(({ name }) => name)).toEqual(["N9", "N8", "N7", "N6", "3 others"]);
    expect(totalOf(groups[4]?.schedules ?? [])).toBe(6n * E18);
    expect(groupsOf(["3", "9", "1", "8", "7"].map((amount) => named(amount, amount)))).toHaveLength(5);
  });
});

describe("titlesOf", () => {
  it("makes short names, and no two alike", () => {
    const groups = ["Total", "x".repeat(40), `${"x".repeat(39)}y`, `0x${"ab".repeat(20)}`, "Team"].map(
      (name): Group => ({ name, schedules: [] }),
    );
    expect(titlesOf(groups, ["Month", "Total"])).toEqual([
      "Total (2)",
      `${"x".repeat(19)}…`,
      `${"x".repeat(19)}… (2)`,
      "0xabab…abab",
      "Team",
    ]);
  });
});

describe("highlightsOf", () => {
  it("finds the first unlock and the largest one", () => {
    // 181 of 365 days have passed at the cliff.
    expect(highlightsOf([TEAM])).toEqual({
      first: time("2027-07-01"),
      last: time("2028-01-01"),
      jump: { time: time("2027-07-01"), amount: 181_000n * E18 },
    });
    expect(highlightsOf([TEAM, SEED])).toMatchObject({ first: time("2027-01-01"), jump: { amount: 181_000n * E18 } });
    expect(highlightsOf([SEED]).jump).toBeNull();
  });
  it("adds up cliffs at the same moment, and prefers the earlier one of two equal ones", () => {
    const later = schedule("A", "365000", "2027-02-01", "2027-08-01", "2028-02-01");
    expect(highlightsOf([later, TEAM, TEAM]).jump).toEqual({ time: TEAM.cliff, amount: 362_000n * E18 });
    expect(highlightsOf([later, TEAM]).jump?.time).toBe(TEAM.cliff);
  });
});

describe("monthsOf", () => {
  it("shows what unlocks in each month", () => {
    const { months, count } = monthsOf(groupsOf([TEAM, SEED]), 100);
    expect(count).toBe(12);
    expect(months[0]).toEqual({
      end: time("2027-02-01"),
      amounts: [0n, 3_100n * E18],
      all: 3_100n * E18,
      soFar: 3_100n * E18,
    });
    // The cliff is on 1 July, so it counts in July. 212 days have passed when July ends.
    expect(months[5]?.amounts).toEqual([0n, 3_000n * E18]);
    expect(months[6]?.amounts).toEqual([212_000n * E18, 3_100n * E18]);
    expect(months[11]).toMatchObject({ end: time("2028-01-01"), soFar: 401_500n * E18 });
  });
  it("starts with the first unlock, and only computes what it's asked for", () => {
    const { months, count } = monthsOf(groupsOf([TEAM]), 2);
    expect(count).toBe(6);
    expect(months.map(({ all }) => all)).toEqual([212_000n * E18, 31_000n * E18]);
  });
  it("has a month for a cliff that comes last", () => {
    const { months, count } = monthsOf(
      groupsOf([SEED, schedule("A", "1", "2027-01-01", "2028-02-01", "2028-02-01")]),
      99,
    );
    expect(count).toBe(14);
    expect(months.at(-1)).toMatchObject({ end: time("2028-03-01"), amounts: [0n, E18] });
    expect(months.at(-2)).toMatchObject({ end: time("2028-02-01"), amounts: [0n, 0n] });
  });
  it("adds up to everything over 2,000 random plans", () => {
    for (let seed = 1; seed <= 2_000; seed++) {
      const r = random(seed);
      const plan = Array.from({ length: r.int(1, 9) }, (_, i): Schedule => {
        const start = time("2027-01-01") + r.int(0, 40) * r.pick([3_600, 86_400, 30 * 86_400]);
        const length = r.int(1, 90) * r.pick([3_600, 86_400, 30 * 86_400]);
        const cliff = start + r.pick([0, length, Math.floor(length / r.int(1, 9))]);
        return { who: `N${i % 7}`, amount: 1n + r.sized(100), start, cliff, end: start + length, transferable: false };
      });
      const groups = groupsOf(plan);
      const { months, count } = monthsOf(groups, 1_000);
      const last = months.at(-1);
      if (months.length !== count || last?.soFar !== totalOf(plan))
        expect.fail(`something is missing for seed ${seed}`);
      let soFar = 0n;
      for (const { end, amounts, all } of months) {
        soFar += all;
        if (amounts.some((amount) => amount < 0n)) expect.fail(`something locks again for seed ${seed}`);
        const free = plan.reduce((sum, one) => sum + (one.cliff === end ? 0n : vestedAt(one, end)), 0n);
        if (soFar !== free) expect.fail(`a month is wrong for seed ${seed}`);
      }
    }
  });
});
