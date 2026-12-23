import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "./errors";
import { invalidateQueries, isSame, type Query, type QueryOptions, queryOf } from "./query";

let count = 0;
/** A question that nobody has asked before, and what it was asked with. */
function question<T>(answer: () => T | Promise<T>, options: Partial<QueryOptions<T>> = {}) {
  const signals: AbortSignal[] = [];
  const queryFn = vi.fn(async ({ signal }: { signal: AbortSignal }) => {
    signals.push(signal);
    return answer();
  });
  const query = queryOf<T>({ queryKey: ["test", ++count], queryFn, ...options });
  return { query, queryFn, signals };
}
/** Stands for a page that shows the answer. */
const watch = (query: Query<never>) => {
  const seen = vi.fn();
  return { seen, leave: query.subscribe(seen) };
};
const later = <T>(ms: number, value: T) => new Promise<T>((resolve) => setTimeout(resolve, ms, value));

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("window", globalThis);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("a question", () => {
  it("is asked once for everybody", async () => {
    const { query, queryFn } = question(() => later(100, "yes"));
    const [one, two] = [watch(query as never), watch(query as never)];
    void query.refetch();
    void query.refetch();
    expect(query.state).toMatchObject({ data: undefined, isFetching: true });
    await vi.advanceTimersByTimeAsync(100);
    expect(queryFn).toHaveBeenCalledTimes(1);
    expect(query.state).toMatchObject({ data: "yes", error: null, isFetching: false, dataUpdatedAt: Date.now() });
    expect(one.seen).toHaveBeenCalled();
    expect(two.seen.mock.calls).toEqual(one.seen.mock.calls);
    expect(queryOf({ queryKey: query.options.queryKey, queryFn })).toBe(query);
  });

  it("is tried three times with growing pauses", async () => {
    const { query, queryFn } = question(() => Promise.reject(new ApiError("UPSTREAM_UNAVAILABLE", 0, null)));
    watch(query as never);
    void query.refetch();
    await vi.advanceTimersByTimeAsync(999);
    expect(queryFn).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(queryFn).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1_999);
    expect(queryFn).toHaveBeenCalledTimes(2);
    expect(query.state).toMatchObject({ error: null, isFetching: true });
    await vi.advanceTimersByTimeAsync(1);
    expect(queryFn).toHaveBeenCalledTimes(3);
    expect(query.state).toMatchObject({ isFetching: false, error: { code: "UPSTREAM_UNAVAILABLE" } });
  });

  it("isn't tried again if the answer would be the same, or if the page doesn't want that", async () => {
    const fact = question(() => Promise.reject(new ApiError("NOT_ERC20", 422, "r1")));
    const once = question(() => Promise.reject(new Error("no")), { retry: false });
    const twice = question(() => Promise.reject(new Error("no")), { retry: 1 });
    for (const { query } of [fact, once, twice]) {
      watch(query as never);
      void query.refetch();
    }
    await vi.advanceTimersByTimeAsync(60_000);
    expect([fact, once, twice].map(({ queryFn }) => queryFn.mock.calls.length)).toEqual([1, 1, 2]);
  });

  it("keeps an older answer when the next one fails, and says why", async () => {
    const answers: (() => string)[] = [
      () => "old",
      () => {
        throw new Error("gone");
      },
      () => "new",
    ];
    const { query } = question(() => answers.shift()?.() as string, { retry: false });
    watch(query as never);
    await Promise.all([query.refetch(), vi.advanceTimersByTimeAsync(0)]);
    const { dataUpdatedAt } = query.state;
    await vi.advanceTimersByTimeAsync(10);
    await query.refetch();
    expect(query.state).toMatchObject({ data: "old", error: { message: "gone" }, dataUpdatedAt });
    // The reason stays in view while it asks again, because there is something to show.
    const third = query.refetch();
    expect(query.state).toMatchObject({ isFetching: true, error: { message: "gone" } });
    await third;
    expect(query.state).toMatchObject({ data: "new", error: null, lastError: null });
  });

  it("starts from nothing when it's asked again, if there is nothing to show", async () => {
    const { query } = question(() => Promise.reject(new Error("gone")), { retry: false });
    watch(query as never);
    await query.refetch();
    expect(query.state).toMatchObject({ error: { message: "gone" }, lastError: { message: "gone" } });
    void query.refetch();
    // Who wants to know can still find out why the last question failed.
    expect(query.state).toMatchObject({ error: null, isFetching: true, lastError: { message: "gone" } });
  });

  it("ends when nobody waits for it any more, and begins again for the next page", async () => {
    const { query, queryFn, signals } = question(() => later(100, "yes"));
    const { seen, leave } = watch(query as never);
    void query.refetch();
    await vi.advanceTimersByTimeAsync(50);
    leave();
    const before = seen.mock.calls.length;
    expect(signals[0]?.aborted).toBe(true);
    expect(query.state).toMatchObject({ data: undefined, isFetching: false });
    await vi.advanceTimersByTimeAsync(100);
    expect(query.state.data).toBeUndefined();
    expect(seen).toHaveBeenCalledTimes(before);
    watch(query as never);
    void query.refetch();
    await vi.advanceTimersByTimeAsync(100);
    expect(queryFn).toHaveBeenCalledTimes(2);
    expect(query.state.data).toBe("yes");
  });

  it("doesn't wait for its next try either", async () => {
    const { query, queryFn } = question(() => Promise.reject(new Error("no")));
    const { leave } = watch(query as never);
    const over = query.refetch();
    await vi.advanceTimersByTimeAsync(500);
    leave();
    await over;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(queryFn).toHaveBeenCalledTimes(1);
    expect(query.state).toMatchObject({ error: null, isFetching: false });
  });

  it("gives the same object for the same answer, so that nothing is drawn again", async () => {
    const answers = [{ items: [{ id: 1 }] }, { items: [{ id: 1 }] }, { items: [{ id: 2 }] }];
    const { query } = question(() => answers.shift());
    watch(query as never);
    await query.refetch();
    const first = query.state.data;
    await query.refetch();
    expect(query.state.data).toBe(first);
    await query.refetch();
    expect(query.state.data).toEqual({ items: [{ id: 2 }] });
  });

  it("is forgotten some time after the last page that shows it", async () => {
    const { query, queryFn } = question(() => "yes", { gcTime: 1_000 });
    const again = () => queryOf({ queryKey: query.options.queryKey, queryFn });
    const first = watch(query as never);
    first.leave();
    await vi.advanceTimersByTimeAsync(999);
    const second = watch(query as never);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(again()).toBe(query);
    second.leave();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(again()).not.toBe(query);

    const forever = question(() => "yes", { gcTime: Number.POSITIVE_INFINITY });
    watch(forever.query as never).leave();
    await vi.advanceTimersByTimeAsync(86_400_000);
    expect(queryOf(forever.query.options)).toBe(forever.query);
  });

  it("begins with what the server knew", () => {
    const fresh = question(() => 2, { initialData: 1 });
    expect(fresh.query.state).toMatchObject({ data: 1, dataUpdatedAt: Date.now() });
    expect(fresh.query.isOlderThan(5_000)).toBe(false);
    const old = question(() => 2, { initialData: 1, initialDataUpdatedAt: 0 });
    expect(old.query.isOlderThan(5_000)).toBe(true);
    expect(old.query.isOlderThan(Number.POSITIVE_INFINITY)).toBe(false);
    // What it already has is newer than what a page brings along.
    queryOf({ ...old.query.options, initialData: 3 });
    expect(old.query.state.data).toBe(1);
  });

  it("belongs to one visitor only on the server", () => {
    vi.unstubAllGlobals();
    const { query } = question(() => 1);
    expect(queryOf(query.options)).not.toBe(query);
  });
});

describe("an answer that is no longer right", () => {
  it("is asked for again at once, if a page shows it", async () => {
    const shown = question(() => later(10, "yes"), { queryKey: ["token", "a", "ETH"] });
    const hidden = question(() => "yes", { queryKey: ["token", "a"] });
    const other = question(() => "yes", { queryKey: ["token", "ab"] });
    const closed = question(() => "yes", { queryKey: ["token", "a", "x"], enabled: false });
    for (const { query } of [shown, other, closed]) watch(query as never);
    watch(hidden.query as never).leave();
    hidden.query.setData(() => "old");
    void shown.query.refetch();
    await vi.advanceTimersByTimeAsync(5);
    invalidateQueries({ queryKey: ["token", "a"] });
    // The answer that was on its way may be older than the change.
    expect(shown.signals[0]?.aborted).toBe(true);
    await vi.advanceTimersByTimeAsync(10);
    expect(shown.queryFn).toHaveBeenCalledTimes(2);
    expect(shown.query.state).toMatchObject({ data: "yes", isFetching: false });
    for (const { queryFn } of [hidden, other, closed]) expect(queryFn).not.toHaveBeenCalled();
    expect(hidden.query.isOlderThan(Number.POSITIVE_INFINITY)).toBe(true);
    expect(shown.query.isOlderThan(5_000)).toBe(false);
  });

  it("can be changed by the page, and then an open question doesn't count any more", async () => {
    const { query } = question(() => later(10, ["from the server"]));
    watch(query as never);
    void query.refetch();
    query.setData((data = []) => [...data, "from the page"]);
    await vi.advanceTimersByTimeAsync(100);
    expect(query.state).toMatchObject({ data: ["from the page"], isFetching: false });
  });
});

describe("isSame", () => {
  it("looks into lists and plain objects, and nowhere else", () => {
    expect(isSame({ a: [1, { b: null }] }, { a: [1, { b: null }] })).toBe(true);
    expect(isSame({ a: 1 }, { a: 1, b: undefined })).toBe(false);
    expect(isSame({ a: undefined }, { b: undefined })).toBe(false);
    expect(isSame([1, 2], { 0: 1, 1: 2 })).toBe(false);
    expect(isSame(10n ** 30n, 10n ** 30n)).toBe(true);
    expect(isSame(null, {})).toBe(false);
    expect(isSame(new Map([[1, 2]]), new Map([[1, 3]]))).toBe(false);
    expect(isSame(new Uint8Array([1]), new Uint8Array([1]))).toBe(false);
  });
});
