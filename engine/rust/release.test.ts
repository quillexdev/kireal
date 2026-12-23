import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { releasedEngine } from "../../packages/engine/parity/released.ts";
import { MAX_TICK, MIN_TICK } from "../../packages/engine/src/index.ts";
import { propertiesOf } from "./release.mjs";

/** What one part of engine/parity/compare.mjs prints at its end. */
const part = (counts: Record<string, number>) => `part 1 of 2, no difference: ${JSON.stringify(counts, null, 1)}\n`;
/** The evidence for each property, by its ID. */
const evidenceFrom = (comparisons: readonly string[]): Record<string, string> =>
  Object.fromEntries(propertiesOf(comparisons).map(([id, , evidence]) => [id, evidence]));

describe("the evidence that the website shows for the second engine", () => {
  it("counts the reports apart from the snapshots that both engines refused", () => {
    const { E4 } = evidenceFrom([
      part({ "canonical reports": 7, "random: report": 900, "random: BAD_TICK": 100, "extreme: report": 1_000 }),
      part({ "random: report": 950, "extreme: OUT_OF_RANGE": 1_050, "damaged: report": 5, "mulDiv: same": 12_500 }),
    ]);
    expect(E4).toContain("4,000 random snapshots, of which 2,850 gave the same report as the first engine");
  });

  it("reads what the comparison really prints", () => {
    const script = fileURLToPath(new URL("../parity/compare.mjs", import.meta.url));
    // The last of 5,000 parts takes the snapshots 5,000 and 10,000 of both kinds.
    const output = execFileSync(process.execPath, [script, releasedEngine(), "5000/5000"], { encoding: "utf8" });
    expect(evidenceFrom([output, output]).E4).toMatch(/^8 random snapshots, of which [2-8] gave the same report/);
  });

  it("doesn't come from a comparison that says nothing, or that saw no report", () => {
    expect(() => propertiesOf([part({ "random: report": 1 }), "part 2 of 2 ended early"])).toThrow("doesn't say");
    expect(() => propertiesOf([part({ "mulDiv: same": 12_500, "random: BAD_TICK": 3 })])).toThrow("a single report");
    expect(() => propertiesOf([])).toThrow("a single report");
  });

  it("names every tick for the prices, and one less for the way back", () => {
    const { E5, E6 } = evidenceFrom([part({ "random: report": 1 })]);
    const ticks = Number(MAX_TICK) - Number(MIN_TICK) + 1;
    expect(E5).toBe(`all ${ticks.toLocaleString("en-US")} ticks`);
    expect(E6).toContain(`all ${ticks.toLocaleString("en-US")} ticks`);
    expect(E6).toContain(`the ${(ticks - 1).toLocaleString("en-US")} below the last one`);
  });
});
