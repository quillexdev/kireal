import { afterEach, describe, expect, it, vi } from "vitest";
import { gate, within } from "./pace.ts";

afterEach(() => void vi.useRealTimers());

describe("an answer that nobody may wait long for", () => {
  it("is given if it comes in time, and otherwise the question goes on without anybody", async () => {
    vi.useFakeTimers();
    expect(await within(100, Promise.resolve("at once"))).toBe("at once");
    await expect(within(100, Promise.reject(new Error("no")))).rejects.toThrow("no");
    expect(vi.getTimerCount()).toBe(0);
    let finished = false;
    const slow = new Promise((done) => setTimeout(done, 150, "late")).then((value) => {
      finished = true;
      return value;
    });
    const answer = within(100, slow);
    await vi.advanceTimersByTimeAsync(100);
    expect([await answer, finished]).toEqual([null, false]);
    await vi.advanceTimersByTimeAsync(50);
    expect(finished).toBe(true);
  });

  it("doesn't bring down the process if it fails after everybody has left", async () => {
    vi.useFakeTimers();
    const failing = new Promise((_, fail) => setTimeout(fail, 150, new Error("too late")));
    const answer = within(100, failing);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(await answer).toBeNull();
  });
});

describe("a gate", () => {
  it("lets so many through at once, in their order, and never loses a place", async () => {
    const enter = gate(3);
    const running = new Set<number>();
    const ends = new Map<number, () => void>();
    const order: number[] = [];
    let most = 0;
    const visits = Array.from({ length: 10 }, (_, n) =>
      enter(async () => {
        order.push(n);
        running.add(n);
        most = Math.max(most, running.size);
        await new Promise<void>((end) => ends.set(n, end));
        running.delete(n);
        if (n % 2 === 1) throw new Error(`no ${n}`);
        return n;
      }),
    );
    for (let n = 0; n < 10; n++) {
      await expect.poll(() => ends.has(n)).toBe(true);
      expect(running.size).toBe(Math.min(3, 10 - n));
      ends.get(n)?.();
    }
    const results = await Promise.allSettled(visits);
    expect(results.map(({ status }) => status)).toEqual(
      Array.from({ length: 10 }, (_, n) => (n % 2 === 1 ? "rejected" : "fulfilled")),
    );
    expect([most, order]).toEqual([3, [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]]);
    // It's empty again.
    expect(await Promise.all([1, 2, 3].map((n) => enter(async () => n)))).toEqual([1, 2, 3]);
  });
});
