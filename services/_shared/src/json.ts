/** JSON for logs, the database and the API. Amounts become decimal strings, because JSON has no integers this large. */
export function toJson(value: unknown): string {
  return JSON.stringify(value, (_, item) => (typeof item === "bigint" ? item.toString() : item));
}
/** The same conversion for values that a library will serialize itself. */
export function jsonValue<T>(value: T): unknown {
  return JSON.parse(toJson(value));
}
