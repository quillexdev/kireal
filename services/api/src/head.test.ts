import { FakeChain, nodeError } from "@kireal/chain/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { headReader, type KnownBlock } from "./head.ts";

const START = 1_800_000_000;
const busy = () => {
  throw nodeError(429, "Too Many Requests");
};

describe("the newest block", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  /** A chain whose clock is this computer's, 500 seconds behind. Nothing may take its time from the computer. */
  function setUp(indexed: () => Promise<KnownBlock | null> = async () => null) {
    vi.setSystemTime((START + 500) * 1000);
    const chain = new FakeChain();
    chain.block = 100n;
    chain.timestamp = BigInt(START);
    return { chain, head: headReader(chain.client, indexed) };
  }
  const fresh = (number: bigint, time: number) => ({ number, time, fresh: true });

  it("is asked for once every two seconds, however many people need it", async () => {
    const { chain, head } = setUp();
    expect(await Promise.all([head(), head(), head()])).toEqual(Array(3).fill(fresh(100n, START)));
    chain.block = 119n;
    chain.timestamp += 1n;
    await vi.advanceTimersByTimeAsync(1_999);
    expect(await head()).toEqual(fresh(100n, START));
    expect(chain.requests).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(await head()).toEqual(fresh(119n, START + 1));
    expect(chain.requests).toHaveLength(2);
  });

  it("stays the last one that is known while the node fails, and its time goes on", async () => {
    const { chain, head } = setUp();
    await head();
    chain.before = busy;
    await vi.advanceTimersByTimeAsync(2_500);
    expect(await head()).toEqual({ number: 100n, time: START + 2, fresh: false });
    await vi.advanceTimersByTimeAsync(3_600_000);
    expect(await head()).toEqual({ number: 100n, time: START + 3_602, fresh: false });
    chain.before = () => {};
    chain.block = 36_100n;
    chain.timestamp = BigInt(START + 3_604);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(await head()).toEqual(fresh(36_100n, START + 3_604));
  });

  it("isn't waited for longer than a second, and only once", async () => {
    const { chain, head } = setUp();
    await head();
    let release = () => {};
    chain.before = () =>
      new Promise<void>((done) => {
        release = done;
      });
    chain.block = 200n;
    chain.timestamp = BigInt(START + 14);
    await vi.advanceTimersByTimeAsync(10_000);
    let answer: unknown;
    void head().then((block) => {
      answer = block;
    });
    await vi.advanceTimersByTimeAsync(999);
    expect(answer).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    expect(answer).toEqual({ number: 100n, time: START + 11, fresh: false });
    // What the slow node says in the end still counts for the next ones.
    release();
    await vi.advanceTimersByTimeAsync(0);
    chain.before = busy;
    await vi.advanceTimersByTimeAsync(5_000);
    expect(await head()).toMatchObject({ number: 200n, time: START + 19, fresh: false });
    expect(vi.getTimerCount()).toBe(0);
  });

  it("isn't waited for at all while the node is known to be slow", async () => {
    const { chain, head } = setUp();
    await head();
    const waiting: (() => void)[] = [];
    chain.before = () => new Promise<void>((done) => waiting.push(done));
    await vi.advanceTimersByTimeAsync(2_000);
    const first = head();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(await first).toEqual({ number: 100n, time: START + 3, fresh: false });
    for (let round = 1; round <= 5; round++) {
      chain.block++;
      await vi.advanceTimersByTimeAsync(2_000);
      const next = head();
      await vi.advanceTimersByTimeAsync(1);
      expect(await next).toEqual({ number: 100n, time: START + 3 + 2 * round, fresh: false });
    }
    expect(waiting).toHaveLength(6);
    // The newest question is answered first. The others only know older blocks.
    for (const release of waiting.toReversed()) {
      release();
      await vi.advanceTimersByTimeAsync(0);
    }
    await vi.advanceTimersByTimeAsync(2_000);
    chain.before = busy;
    expect(await head()).toMatchObject({ number: 105n, fresh: false });
  });

  it("comes from the index if the node hasn't answered since the start", async () => {
    let reads = 0;
    const { chain, head } = setUp(async () => {
      reads++;
      return { number: 90n, time: START - 1, at: Date.now() - 7_900 };
    });
    chain.before = busy;
    expect(await head()).toEqual({ number: 90n, time: START + 6, fresh: false });
    await vi.advanceTimersByTimeAsync(2_000);
    chain.before = () => {};
    expect(await head()).toEqual(fresh(100n, START));
    // From now on it isn't needed any more.
    chain.before = busy;
    await vi.advanceTimersByTimeAsync(2_000);
    expect(await head()).toEqual({ number: 100n, time: START + 2, fresh: false });
    expect(reads).toBe(1);
  });

  it("isn't made up when no node has ever given one", async () => {
    const { chain, head } = setUp();
    chain.before = busy;
    await expect(Promise.all([head(), head()])).rejects.toThrow("Too Many Requests");
    expect(chain.requests).toHaveLength(1);
    const broken = setUp(() => Promise.reject(new Error("no database")));
    broken.chain.before = busy;
    await expect(broken.head()).rejects.toThrow("Too Many Requests");
    // Nobody has to wait until that is forgotten.
    chain.before = () => {};
    expect(await head()).toEqual(fresh(100n, START));
  });
});
