import { describe, expect, it } from "vitest";
import { random } from "../../../engine/vectors/random.mjs";
import { percentRead } from "./progress.ts";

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
