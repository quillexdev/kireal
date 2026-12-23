import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { computeReport, parseResult, parseSnapshot, viewOf } from "@kireal/engine";
import { describe, expect, it } from "vitest";
import type { Report } from "./api";
import { outcomeOf } from "./recomputed";

const compute = (name: string) => {
  const snapshot = readFileSync(fileURLToPath(new URL(`../../../engine/vectors/${name}.snapshot`, import.meta.url)));
  const { hash, result } = computeReport(snapshot);
  return { hash, view: viewOf(parseSnapshot(snapshot), parseResult(result)) };
};
/** What the API would say about it. The files know nothing about a symbol, a hook or a check. */
const published = ({ hash, view }: ReturnType<typeof compute>) =>
  ({
    ...view,
    hash,
    token: { ...view.token, symbol: "REH", name: null },
    pools: view.pools.map((pool) => ({ ...pool, hook: null })),
    sizes: view.sizes.map((size) => ({ ...size, check: "match" })),
    anchors: [],
  }) as unknown as Report;

type Path = readonly (string | number)[];
/** Every single value in something, by the way to it. */
const valuesIn = (thing: unknown, path: Path = []): Path[] =>
  thing !== null && typeof thing === "object"
    ? Object.entries(thing).flatMap(([key, value]) => valuesIn(value, [...path, key]))
    : [path];
/** A copy of a report in which one thing is something else. */
function changed(report: Report, path: Path, change: (value: unknown) => unknown): Report {
  const copy = structuredClone(report);
  let place = copy as unknown as Record<string | number, unknown>;
  for (const key of path.slice(0, -1)) place = place[key] as Record<string | number, unknown>;
  const last = path.at(-1) as string;
  place[last] = change(place[last]);
  return copy;
}

describe("a report that was computed again", () => {
  it("matches if the API says the same as the files, whatever else it says", () => {
    for (const name of ["S1", "S2", "S3", "S4", "S5", "S6", "S7"]) {
      const computed = compute(name);
      expect([name, outcomeOf(published(computed), computed)]).toEqual([name, "match"]);
    }
  });

  it("doesn't match if the API says anything else than the files", () => {
    // S2 has pools of both kinds, S5 has pools with hooks too.
    for (const name of ["S2", "S5"]) {
      const computed = compute(name);
      const report = published(computed);
      const paths = valuesIn(computed.view);
      expect(paths.length).toBeGreaterThan(100);
      for (const path of paths) {
        const other = changed(report, path, (value) => (typeof value === "number" ? value + 1 : `${value}0`));
        expect([path, outcomeOf(other, computed)]).toEqual([path, "other-numbers"]);
      }
    }
  });

  it("doesn't match if something is missing, or was added to a list", () => {
    const computed = compute("S2");
    const report = published(computed);
    for (const path of [["pools"], ["sizes"], ["sizes", 7, "engine", "legs"], ["excluded"]]) {
      const lists = [(list: unknown) => (list as unknown[]).slice(1), (list: unknown) => [...(list as unknown[]), {}]];
      for (const change of [...lists, () => undefined, () => null]) {
        expect([path, outcomeOf(changed(report, path, change), computed)]).toEqual([path, "other-numbers"]);
      }
    }
  });

  it("is another report if the hash is another one, or the snapshot can't be read", () => {
    const computed = compute("S1");
    const report = published(computed);
    expect(outcomeOf(report, { ...computed, hash: `0x${"0".repeat(64)}` as const })).toBe("other-file");
    expect(outcomeOf(report, { code: "BAD_END" })).toBe("other-file");
  });
});
