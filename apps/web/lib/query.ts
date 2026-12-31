import { useEffect, useSyncExternalStore } from "react";
import { canRetry } from "./errors";

// The part of TanStack Query that these pages need, with the same names. The library itself would make up a twelfth of
// what every first visit has to load. Everybody who asks for the same key shares one question and its answer. Only the
// wallet still brings the library along, and only on the pages that use one.

export interface QueryState<T> {
  readonly data: T | undefined;
  /** Why the last question failed. An older answer stays in `data`. */
  readonly error: Error | null;
  readonly isFetching: boolean;
  /** Unix milliseconds. 0 before the first answer. */
  readonly dataUpdatedAt: number;
  /** The same as `error`, but it also stays while a question runs that starts from nothing. */
  readonly lastError: Error | null;
}
/** `P` is `T` too. With a name of its own, TypeScript can find out what `T` is by looking at what `queryFn` returns. */
export interface QueryOptions<T, P = T> {
  /** Must have a JSON text of its own. */
  readonly queryKey: readonly unknown[];
  /** The signal says that nobody waits for the answer any more. */
  readonly queryFn: (context: { readonly signal: AbortSignal; readonly previous: P | undefined }) => Promise<T>;
  readonly enabled?: boolean | undefined;
  /** What the server already knew. It counts as new, unless `initialDataUpdatedAt` says something else. */
  readonly initialData?: T | undefined;
  readonly initialDataUpdatedAt?: number | undefined;
  /** For how many milliseconds an answer is new enough for a page that opens. */
  readonly staleTime?: number | undefined;
  /** For how long an answer is kept after nobody shows it any more. */
  readonly gcTime?: number | undefined;
  /** Asks again after so many milliseconds, as long as the page can be seen. */
  readonly refetchInterval?:
    | number
    | false
    | ((query: { readonly state: QueryState<T> }) => number | false)
    | undefined;
  /** How many more tries there are after the first, with pauses of 1, 2, 4 … seconds. */
  readonly retry?: number | false | undefined;
}

const UNASKED: QueryState<never> = {
  data: undefined,
  error: null,
  isFetching: false,
  dataUpdatedAt: 0,
  lastError: null,
};
const STALE_AFTER = 5_000;
const FORGET_AFTER = 5 * 60_000;

export const pause = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const stop = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", stop);
      resolve();
    }, ms);
    if (signal.aborted) stop();
    else signal.addEventListener("abort", stop, { once: true });
  });

/** Whether two answers say the same. Anything but lists and plain objects only equals itself. */
export function isSame(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  const kind = Object.getPrototypeOf(a);
  if (kind !== Object.getPrototypeOf(b) || (kind !== Object.prototype && kind !== Array.prototype)) return false;
  const [mine, theirs] = [a as Record<string, unknown>, b as Record<string, unknown>];
  const names = Object.keys(mine);
  return (
    names.length === Object.keys(theirs).length &&
    names.every((name) => Object.hasOwn(theirs, name) && isSame(mine[name], theirs[name]))
  );
}

/** One question, and the newest answer to it. */
export class Query<T> {
  state: QueryState<T> = UNASKED;
  private readonly watchers = new Set<() => void>();
  private asking: { readonly stop: AbortController; readonly over: Promise<void> } | null = null;
  private isInvalid = false;
  private forgetting: ReturnType<typeof setTimeout> | undefined;

  constructor(
    private readonly id: string,
    public options: QueryOptions<T>,
  ) {
    this.start(options);
  }

  /** Takes what the server knew, if there is no answer yet. */
  start({ initialData, initialDataUpdatedAt = Date.now() }: QueryOptions<T>): void {
    if (this.state.data !== undefined || initialData === undefined) return;
    this.state = { ...this.state, data: initialData, dataUpdatedAt: initialDataUpdatedAt };
  }
  readonly current = () => this.state;

  isOlderThan(ms: number): boolean {
    const { data, dataUpdatedAt } = this.state;
    return data === undefined || this.isInvalid || Date.now() - dataUpdatedAt >= ms;
  }

  /** Asks, unless it's already asking. It never throws, because the answer is in `state`. */
  readonly refetch = (): Promise<void> => {
    if (this.asking) return this.asking.over;
    const stop = new AbortController();
    const over = this.ask(stop.signal);
    this.asking = { stop, over };
    // As long as there is no answer, a new question starts from nothing.
    const isFirst = this.state.data === undefined;
    this.set({ isFetching: true, ...(isFirst && { error: null }) });
    return over;
  };

  private async ask(signal: AbortSignal): Promise<void> {
    // Everybody has to know about this question before it runs any code of the page, which may ask again.
    await null;
    let result: Partial<QueryState<T>>;
    try {
      const data = await this.tries(signal);
      const kept = isSame(this.state.data, data) ? this.state.data : data;
      result = { data: kept, error: null, lastError: null, dataUpdatedAt: Date.now() };
    } catch (thrown) {
      const error = thrown instanceof Error ? thrown : new Error(String(thrown));
      result = { error, lastError: error };
    }
    // Whoever stopped it has already said what is true now.
    if (signal.aborted) return;
    this.asking = null;
    if (result.error === null) this.isInvalid = false;
    this.set({ ...result, isFetching: false });
  }

  private async tries(signal: AbortSignal): Promise<T> {
    const { queryFn, retry = 2 } = this.options;
    for (let failures = 0; ; failures++) {
      try {
        return await queryFn({ signal, previous: this.state.data });
      } catch (error) {
        if (signal.aborted || failures >= Number(retry) || !canRetry(error)) throw error;
        await pause(1_000 * 2 ** failures, signal);
      }
    }
  }

  /** Changes the answer from outside. A question that is still open doesn't know about that, so it ends. */
  readonly setData = (change: (data: T | undefined) => T): void => {
    this.stop();
    const data = change(this.state.data);
    this.set({ data, error: null, lastError: null, isFetching: false, dataUpdatedAt: Date.now() });
  };

  /** Something has changed, so the answer is no longer right, and neither is one that is still on its way. */
  invalidate(): void {
    this.stop();
    this.isInvalid = true;
    if (this.watchers.size > 0 && this.options.enabled !== false) void this.refetch();
    else this.set({ isFetching: false });
  }

  readonly subscribe = (watcher: () => void) => {
    clearTimeout(this.forgetting);
    this.watchers.add(watcher);
    // It was forgotten between the first drawing and this moment.
    if (!queries.has(this.id)) queries.set(this.id, this as Query<unknown>);
    return () => {
      this.watchers.delete(watcher);
      if (this.watchers.size > 0) return;
      this.stop();
      this.state = { ...this.state, isFetching: false };
      const { gcTime = FORGET_AFTER } = this.options;
      if (gcTime === Number.POSITIVE_INFINITY) return;
      this.forgetting = setTimeout(() => {
        if (queries.get(this.id) === this) queries.delete(this.id);
      }, gcTime);
    };
  };

  private stop(): void {
    this.asking?.stop.abort();
    this.asking = null;
  }
  private set(changes: Partial<QueryState<T>>): void {
    this.state = { ...this.state, ...changes };
    for (const watcher of [...this.watchers]) watcher();
  }
}

const queries = new Map<string, Query<unknown>>();
const idOf = (key: readonly unknown[]) => JSON.stringify(key);

export function queryOf<T>(options: QueryOptions<T>): Query<T> {
  const id = idOf(options.queryKey);
  const known = queries.get(id) as Query<T> | undefined;
  if (known) {
    known.start(options);
    return known;
  }
  const query = new Query(id, options);
  // The server draws pages for many people at once, so nothing may stay there.
  if (typeof window !== "undefined") queries.set(id, query as Query<unknown>);
  return query;
}

/** Every answer whose key begins like this is out of date. What a page shows is asked for again at once. */
export function invalidateQueries({ queryKey }: { readonly queryKey: readonly unknown[] }): void {
  // The JSON text of a list without its last bracket.
  const start = idOf(queryKey).slice(0, -1);
  for (const [id, query] of [...queries]) if (id === `${start}]` || id.startsWith(`${start},`)) query.invalidate();
}

export interface QueryResult<T> extends QueryState<T> {
  readonly isError: boolean;
  readonly refetch: () => Promise<void>;
  readonly setData: (change: (data: T | undefined) => T) => void;
}

export function useQuery<T, P = T>(asked: QueryOptions<T, P>): QueryResult<T> {
  const options = asked as unknown as QueryOptions<T>;
  const { enabled = true, staleTime = STALE_AFTER, refetchInterval = false } = options;
  const query = queryOf(options);
  const state = useSyncExternalStore(query.subscribe, query.current, query.current);
  const every = enabled && (typeof refetchInterval === "function" ? refetchInterval({ state }) : refetchInterval);

  // Before the others, because they may ask at once. The function sees what the page shows now.
  useEffect(() => {
    query.options = options;
  });
  useEffect(() => {
    if (!enabled) return;
    const ask = () => {
      if (query.isOlderThan(staleTime)) void query.refetch();
    };
    // From another site, the back button can bring a page back just as it was when somebody left it.
    const onShow = ({ persisted }: PageTransitionEvent) => {
      if (persisted) ask();
    };
    ask();
    window.addEventListener("online", ask);
    window.addEventListener("pageshow", onShow);
    return () => {
      window.removeEventListener("online", ask);
      window.removeEventListener("pageshow", onShow);
    };
  }, [query, enabled, staleTime]);
  useEffect(() => {
    if (!every) return;
    const ask = () => {
      if (!document.hidden) void query.refetch();
    };
    // Somebody comes back to a page that was hidden for a while.
    const onReturn = () => {
      if (query.isOlderThan(every)) ask();
    };
    const timer = setInterval(ask, every);
    document.addEventListener("visibilitychange", onReturn);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onReturn);
    };
  }, [query, every]);

  return { ...state, isError: state.error !== null, refetch: query.refetch, setData: query.setData };
}
