import { describe, expect, it } from "vitest";
import { priceText } from "./format";
import { parseAmount, typedNumber } from "./parse";
import { ticksUpTo } from "./scale";

describe("parseAmount", () => {
  it.each([
    ["1", 1_000_000n],
    ["1.5", 1_500_000n],
    [" 1,234.5 ", 1_234_500_000n],
    ["1 000", 1_000_000_000n],
    [".25", 250_000n],
    ["5.", 5_000_000n],
    ["0.1000000", 100_000n],
    ["0", 0n],
  ])("reads %j", (text, amount) => {
    expect(parseAmount(text, 6)).toBe(amount);
  });
  it.each(["", ".", "abc", "1.2.3", "1,23", "-1", "1e6", "0.0000001", "0x10"])("refuses %j", (text) => {
    expect(parseAmount(text, 6)).toBeNull();
  });
});

describe("typedNumber", () => {
  /** A field after somebody changed something, with the caret behind it. */
  const after = (value: string, caret = value.length, inputType = "insertText") => {
    const field = {
      value,
      selectionStart: caret,
      setRangeText: (text: string, start: number, end: number) => {
        field.value = field.value.slice(0, start) + text + field.value.slice(end);
      },
    };
    return { currentTarget: field, nativeEvent: { inputType } } as unknown as Parameters<typeof typedNumber>[0];
  };
  const [comma, point] = [() => true, () => false];

  it("takes a typed comma for a decimal point where people write it like this", () => {
    expect(typedNumber(after("0,"), comma)).toBe("0.");
    expect(typedNumber(after("12,5", 3), comma)).toBe("12.5");
    expect(typedNumber(after(",", 1, "insertCompositionText"), comma)).toBe(".");
    expect(typedNumber(after("0,"), point)).toBe("0,");
  });
  it("leaves everything else alone", () => {
    expect(typedNumber(after("1,234", 5), comma)).toBe("1,234");
    expect(typedNumber(after("1,234.5", 2, "insertFromPaste"), comma)).toBe("1,234.5");
    expect(typedNumber(after("1,", 2, "deleteContentBackward"), comma)).toBe("1,");
    expect(typedNumber(after(""), comma)).toBe("");
  });
});

describe("priceText", () => {
  it("writes small prices out", () => {
    expect(priceText("0.000000001004218000")).toBe("0.000000001004");
    expect(priceText("0.000000000000000007")).toBe("0.000000000000000007");
    expect(priceText("0.000000000000000000")).toBe("<0.000000000000000001");
    expect(priceText("0.012345678900000000")).toBe("0.0123456");
    expect(priceText("1234.567800000000000000")).toBe("1,234.56");
  });
});

describe("ticksUpTo", () => {
  it("counts in round steps", () => {
    expect(ticksUpTo(1_000n)).toEqual([0n, 500n, 1_000n]);
    expect(ticksUpTo(950n)).toEqual([0n, 500n]);
    expect(ticksUpTo(0n)).toEqual([0n]);
    expect(ticksUpTo(3n)).toEqual([0n, 1n, 2n, 3n]);
  });
});
