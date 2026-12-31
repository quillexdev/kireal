import { describe, expect, it } from "vitest";
import { percentAxis, ticksUpTo } from "./scale";

describe("ticksUpTo", () => {
  it("gives round numbers from zero up to the highest one at most", () => {
    expect(ticksUpTo(1_000n)).toEqual([0n, 500n, 1_000n]);
    expect(ticksUpTo(799n)).toEqual([0n, 200n, 400n, 600n]);
    expect(ticksUpTo(3n)).toEqual([0n, 1n, 2n, 3n]);
    expect(ticksUpTo(0n)).toEqual([0n]);
  });
});

describe("percentAxis", () => {
  it("always has room for 100%, however low everything is", () => {
    for (const highest of [0, 3, 99.9, 100]) {
      const { end, ticks } = percentAxis(highest);
      expect(end).toBeCloseTo(110);
      expect(ticks).toEqual([0, 25, 50, 75, 100]);
    }
  });

  it("goes on above the highest number, with a few round lines", () => {
    expect(percentAxis(104).ticks).toEqual([0, 25, 50, 75, 100]);
    expect(percentAxis(150).ticks).toEqual([0, 25, 50, 75, 100, 125, 150]);
    expect(percentAxis(400).ticks).toEqual([0, 100, 200, 300, 400]);
    for (const highest of [100.1, 104, 160, 1_234, 1e9]) {
      const { end, ticks } = percentAxis(highest);
      expect(end).toBeGreaterThan(highest);
      expect(ticks.at(-1)).toBeLessThanOrEqual(end);
      expect(ticks.length).toBeGreaterThan(3);
      expect(ticks.length).toBeLessThan(9);
    }
  });
});
