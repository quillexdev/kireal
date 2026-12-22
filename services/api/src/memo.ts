/**
 * Remembers the answers to a slow question for a while. Callers that come at the same time share one answer, and a
 * failure isn't remembered.
 */
export function memo<T>(
  { ttlMs, max = 1, now = Date.now }: { readonly ttlMs: number; readonly max?: number; readonly now?: () => number },
  ask: (key: string) => Promise<T>,
): (key?: string) => Promise<T> {
  const known = new Map<string, { readonly at: number; readonly value: Promise<T> }>();
  return (key = "") => {
    const entry = known.get(key);
    if (entry && now() - entry.at < ttlMs) return entry.value;
    known.delete(key);
    const value = ask(key);
    known.set(key, { at: now(), value });
    value.catch(() => {
      if (known.get(key)?.value === value) known.delete(key);
    });
    // The first one is the oldest.
    if (known.size > max) known.delete(known.keys().next().value as string);
    return value;
  };
}
