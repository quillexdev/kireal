import { expect, it } from "vitest";
import { brokenSnapshot, randomSnapshot } from "../../../engine/vectors/random.mjs";
import { EngineError, run } from "../../../engine/vectors/reference.mjs";
import { computeReport, KirealError, parseResult, parseSnapshot } from "../src/index.ts";
import { troubleWithSizes } from "./sizes.ts";

export const SHARDS = 8;
const outcome = (work: () => string): string => {
  try {
    return work();
  } catch (error) {
    if (error instanceof KirealError || error instanceof EngineError) return `error ${error.code}`;
    throw error;
  }
};
const ours = (text: string) =>
  outcome(() => {
    const snapshot = new TextEncoder().encode(text);
    const { result, hash } = computeReport(snapshot);
    const trouble = troubleWithSizes(parseResult(result), parseSnapshot(snapshot).pools);
    if (trouble) expect.fail(`${trouble}:\n${text}`);
    return `${new TextDecoder().decode(result)}${hash}`;
  });
const reference = (text: string) =>
  outcome(() => {
    const { result, hash } = run(text);
    return `${result}${hash}`;
  });

/**
 * One eighth of 10,000 random snapshots and 2,000 damaged ones. Every byte has to match the reference engine, and in
 * every report a larger sale never pays less, no pool alone pays more, and nothing is sold that wasn't asked for.
 */
export function compareWithReference(shard: number): void {
  it(`matches the reference engine, part ${shard} of ${SHARDS}`, { timeout: 400_000 }, () => {
    const seen: Record<string, number> = {};
    const compare = (kind: string, seed: number, text: string) => {
      const mine = ours(text);
      const theirs = reference(text);
      if (mine !== theirs) expect.fail(`${kind} snapshot ${seed} differs:\n${text}\n${mine}\n${theirs}`);
      const key = `${kind} ${mine.startsWith("error") ? mine : "report"}`;
      seen[key] = (seen[key] ?? 0) + 1;
    };
    for (let seed = shard; seed <= 10_000; seed += SHARDS) compare("random", seed, randomSnapshot(seed));
    for (let seed = shard; seed <= 2_000; seed += SHARDS) compare("damaged", seed, brokenSnapshot(seed));
    console.log(`part ${shard}: ${JSON.stringify(seen)}`);
    // Most files must be valid, or this test would only compare refusals.
    expect(seen["random report"]).toBeGreaterThan(1000);
    expect(Object.keys(seen).length).toBeGreaterThan(8);
  });
}
