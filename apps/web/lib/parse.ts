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
