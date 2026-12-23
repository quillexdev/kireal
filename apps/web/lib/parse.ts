import type { ChangeEvent } from "react";

/**
 * Whether people type a comma for decimals here. On an iPhone it's the only separator in reach if its region has it, and
 * only there does the browser know this property.
 */
const hasDecimalComma = () => (1.5).toLocaleString().includes(",") || CSS.supports("-webkit-touch-callout: none");

/** What stands in a field for a number after somebody typed there. A pasted "1,234.5" stays as it is. */
export function typedNumber(
  { currentTarget: field, nativeEvent }: Pick<ChangeEvent<HTMLInputElement>, "currentTarget" | "nativeEvent">,
  isDecimal = hasDecimalComma,
): string {
  const caret = field.selectionStart ?? 0;
  const isTyped = /^insert(Text|CompositionText)$/.test((nativeEvent as InputEvent).inputType);
  if (isTyped && field.value[caret - 1] === "," && isDecimal()) field.setRangeText(".", caret - 1, caret, "end");
  return field.value;
}

/** An amount that somebody typed, in the smallest unit. Null if it isn't a number, or has too many decimals. */
export function parseAmount(text: string, decimals: number): bigint | null {
  const plain = text.trim().replace(/[\s_]/g, "");
  const isGrouped = /^\d{1,3}(,\d{3})+(\.\d*)?$/.test(plain);
  const [, whole = "", fraction = ""] = /^(\d*)(?:\.(\d*))?$/.exec(isGrouped ? plain.replaceAll(",", "") : plain) ?? [];
  if (whole === "" && fraction === "") return null;
  const digits = fraction.replace(/0+$/, "");
  if (digits.length > decimals || whole.length > 60) return null;
  return BigInt(whole || "0") * 10n ** BigInt(decimals) + BigInt(digits.padEnd(decimals, "0") || "0");
}
