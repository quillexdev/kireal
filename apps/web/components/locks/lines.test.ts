import { describe, expect, it } from "vitest";
import { EMPTY_ROW, type Row } from "../../lib/schedules";
import { isMistyped } from "./checksum";
import { batchesOf, batchSizeOf, checkLine, checkLines, linesText } from "./lines";

const [ANNA, TOKEN, LOCKS] = [`0x${"a".repeat(40)}`, `0x${"c".repeat(40)}`, `0x${"d".repeat(40)}`];
const START = 1_800_000_000;
const RULES = { decimals: 18, now: START, token: TOKEN, contract: LOCKS, isMistyped };
const row = { who: ANNA, amount: "5", start: String(START), cliff: "", end: String(START + 3_600), transferable: "" };

describe("isMistyped", () => {
  // The examples of EIP-55.
  const right = [
    "0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed",
    "0xfB6916095ca1df60bB79Ce92cE3Ea74c37c5d359",
    "0xdbF03B407c01E7cD3CBea99509d93f8DDDC8C6FB",
    "0xD1220A0cf47c7B9Be7A2E6BA89F429762e7b9aDb",
    "0x52908400098527886E0F7030069857D2E4169EE7",
    "0xde709f2102306220921060314715629080e2fb77",
  ];
  it("accepts a right checksum, and addresses without one", () => {
    for (const address of right) expect(isMistyped(address), address).toBe(false);
    expect(isMistyped("0x5AAEB6053F3E94C9B9A09F33669435E7EF1BEAED")).toBe(false);
  });
  it("finds one wrong character", () => {
    expect(isMistyped("0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAee")).toBe(true);
    expect(isMistyped("0x5AAeb6053F3E94C9b9A09f33669435E7Ef1BeAed")).toBe(true);
  });
});

describe("checkLine", () => {
  const check = (change: Partial<Row>, now = START) =>
    checkLine({ ...row, ...change }, { ...RULES, now, token: TOKEN.toUpperCase().replace("X", "x") });

  it("gives the lock that a line describes", () => {
    expect(check({})).toEqual({
      who: ANNA,
      amount: 5n * 10n ** 18n,
      start: START,
      cliff: START,
      end: START + 3_600,
      transferable: false,
    });
  });
  it("refuses beneficiaries that could never use the tokens", () => {
    expect(check({ who: LOCKS })).toBe("this is the lock contract's own address.");
    expect(check({ who: TOKEN })).toBe("this is the address of the token, not of a wallet.");
    expect(check({ who: "0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAee" })).toBe(
      "this address has a typo. Copy it again.",
    );
  });
  it("leaves time for a signature when the start is almost too old", () => {
    const year = 365 * 86_400;
    expect(check({}, START + year - 600)).toMatchObject({ start: START });
    expect(check({}, START + year - 599)).toBe("the start can't be more than a year ago.");
    expect(check({}, START + year)).toBe("the start can't be more than a year ago.");
  });
});

describe("a table of lines", () => {
  it("keeps the numbers that people see, also after blank lines and lines that are done", () => {
    const rows = [EMPTY_ROW, row, { ...row, amount: "" }, EMPTY_ROW, row];
    const { lines, problems } = checkLines(rows, 101, RULES);
    expect(lines.map(({ line }) => line)).toEqual([102, 105]);
    expect([...problems]).toEqual([[2, "enter an amount, with at most 18 decimals."]]);
  });
  it("names a few lines and counts the rest", () => {
    expect(linesText([3])).toBe("line 3");
    expect(linesText([3, 5])).toBe("lines 3 and 5");
    expect(linesText([3, 5, 9])).toBe("lines 3, 5 and 9");
    expect(linesText([3, 5, 9, 12, 13])).toBe("lines 3, 5, 9 and 2 more");
  });
});

describe("batches", () => {
  it("are smaller while the contract is new on mainnet", () => {
    const day = 86_400;
    const size = (locksOpenSince: number | null) => batchSizeOf({ env: "production", locksOpenSince }, START);
    expect([size(null), size(START - 30 * day + 1), size(START - 30 * day)]).toEqual([25, 25, 100]);
    expect(batchSizeOf({ env: "staging", locksOpenSince: null }, START)).toBe(100);
  });
  it("keep the order", () => {
    expect(batchesOf([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]]);
    expect(batchesOf([], 2)).toEqual([]);
  });
});
