/**
 * Remembers the answers to a slow question for a while. Callers that come at the same time share one answer, however
 * long it takes. Its time starts when it's there. A failure isn't remembered.
 */
export function memo<T>(
  { ttlMs, max = 1, now = Date.now }: { readonly ttlMs: number; readonly max?: number; readonly now?: () => number },
  ask: (key: string) => Promise<T>,
): (key?: string) => Promise<T> {
  interface Entry {
    readonly value: Promise<T>;
    /** Null while nobody knows the answer. */
    since: number | null;
  }
  const known = new Map<string, Entry>();
  return (key = "") => {
    const old = known.get(key);
    if (old && (old.since === null || now() - old.since < ttlMs)) return old.value;
    const entry: Entry = { value: ask(key), since: null };
    known.delete(key);
    known.set(key, entry);
    entry.value.then(
      () => {
        entry.since = now();
      },
      () => {
        if (known.get(key) === entry) known.delete(key);
      },
    );
    // The first one is the oldest.
    if (known.size > max) known.delete(known.keys().next().value as string);
    return entry.value;
  };
}
