import { describe, expect, it } from "vitest";
import { randomSnapshot } from "../../../engine/vectors/random.mjs";
import { computeReport, parseResult, parseSnapshot, sell } from "../src/index.ts";
import { troubleWithSizes } from "./sizes.ts";

const bytes = new TextEncoder().encode(randomSnapshot(4));
const { pools } = parseSnapshot(bytes);
const report = parseResult(computeReport(bytes).result);
/** The report with another number in one of its sizes. */
const changed = (bps: number, change: { sold?: bigint; out?: bigint }) => ({
  sizes: report.sizes.map((size) => (size.bps === bps ? { ...size, ...change } : size)),
});
const at = (bps: number) => {
  const size = report.sizes.find((one) => one.bps === bps);
  if (!size) throw new Error(`The report has no ${bps} bps`);
  return size;
};

describe("the sizes of a report", () => {
  it("are fine as the engine computes them", () => {
    expect(pools.length).toBeGreaterThan(1);
    expect(at(2500).out).toBeGreaterThan(at(1000).out);
    expect(troubleWithSizes(report, pools)).toBeNull();
  });

  it("can't sell more than was asked for", () => {
    const { amount } = at(500);
    expect(troubleWithSizes(changed(500, { sold: amount }), pools)).toBeNull();
    expect(troubleWithSizes(changed(500, { sold: amount + 1n }), pools)).toContain("500 bps sells");
  });

  it("can't pay less than a smaller size", () => {
    const { out } = at(1000);
    // Without pools, so that only the other sizes count.
    expect(troubleWithSizes(changed(2500, { out }), [])).toBeNull();
    expect(troubleWithSizes(changed(2500, { out: out - 1n }), [])).toContain("2500 bps pays");
  });

  it("can't pay less than one of the pools alone", () => {
    // The smallest size, because no other one comes before it.
    const [best = 0n] = pools.map((pool) => sell(pool, at(10).amount).out).sort((a, b) => (a > b ? -1 : 1));
    expect(troubleWithSizes(changed(10, { out: best }), pools)).toBeNull();
    expect(troubleWithSizes(changed(10, { out: best - 1n }), pools)).toContain("pays alone");
  });
});
