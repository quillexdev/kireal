import { FakeChain } from "@kireal/chain/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { random } from "../../../engine/vectors/random.mjs";
import { percentRead, secondsBehind, secondsIdle } from "./progress.ts";

describe("how much of the chain has been read", () => {
  it("is a hundred percent only when nothing is missing", () => {
    // On mainnet an index is never at the very newest block. These are two minutes.
    expect(percentRead(0n, 8_800n, 10_000n)).toBe(100);
    expect(percentRead(0n, 8_799n, 10_000n)).toBe(87);
    expect(percentRead(0n, 99_998_799n, 100_000_000n)).toBe(99);
    expect(percentRead(0n, 99_998_800n, 100_000_000n)).toBe(100);
    // The index can be ahead of the node that is asked, or start at the newest block.
    expect(percentRead(0n, 10_001n, 10_000n)).toBe(100);
    expect(percentRead(10_001n, 10_000n, 10_000n)).toBe(100);
  });

  it("is nothing before the first block that matters has been read", () => {
    expect(percentRead(9_000_000n, 9_000_000n, 40_000_000n)).toBe(0);
    expect(percentRead(9_000_000n, 8_999_999n, 40_000_000n)).toBe(0);
    expect(percentRead(9_000_000n, 0n, 40_000_000n)).toBe(0);
  });

  it("is rounded down, and never falls while the index goes on", () => {
    const r = random(100);
    for (let round = 0; round < 2_000; round++) {
      const first = r.below(1n << 40n);
      const length = 1_201n + r.sized(40);
      const head = first + length;
      let before = 0;
      const steps = Array.from({ length: 6 }, () => r.below(length - 1_200n)).sort((a, b) => (a < b ? -1 : 1));
      for (const done of steps) {
        const percent = percentRead(first, first + done, head);
        const exact = BigInt(percent) * length <= 100n * done && 100n * done < BigInt(percent + 1) * length;
        expect(exact, `${percent}% for ${done} of ${length}`).toBe(true);
        expect(percent).toBeGreaterThanOrEqual(before);
        before = percent;
      }
    }
  });
});

describe("how late an index is", () => {
  const CLOCK = 1_800_000_000;
  beforeEach(() => void vi.useFakeTimers({ toFake: ["Date"], now: CLOCK * 1000 }));
  afterEach(() => void vi.useRealTimers());

  /** For a node whose newest block has this time, and an index that ends 300 seconds before it. */
  function index(time: number) {
    const chain = new FakeChain();
    chain.timestamp = BigInt(time - 300);
    const newest = { number: chain.block, time };
    return { chain, behind: (headBlock: bigint) => secondsBehind(chain.client, { headBlock }, newest) };
  }

  it("is the time between its last block and the newest one", async () => {
    const { chain, behind } = index(CLOCK);
    expect(await behind(400n)).toBe(300);
    expect(chain.requests.map(({ block }) => block)).toEqual([400n]);
    // The node may not have a newer block yet, so it isn't asked for one.
    expect([await behind(1_000n), await behind(1_007n)]).toEqual([0, 0]);
    expect(chain.requests).toHaveLength(1);
  });

  it("follows the clock if the node is late itself, but not if the chain's time is ahead of it", async () => {
    const late = index(CLOCK - 3_600);
    expect([await late.behind(400n), await late.behind(1_000n)]).toEqual([3_900, 3_600]);
    // The private chain can jump ahead by months.
    const ahead = index(CLOCK + 90 * 86_400);
    expect([await ahead.behind(400n), await ahead.behind(1_000n)]).toEqual([300, 0]);
  });

  it("is also the time since it last got further", () => {
    expect(secondsIdle({ updatedAt: new Date(Date.now() - 330_000) })).toBeCloseTo(330, 0);
  });
});
