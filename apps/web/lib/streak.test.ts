import { describe, expect, it } from "vitest";
import { FIELD, streakFor } from "./streak.ts";

/** The area of a path made of M, L, H, V, h, v and z, by the shoelace formula. */
function areaOf(path: string): { area: number; right: number; left: number } {
  let [x, y, area, right, left] = [0, 0, 0, 0, FIELD];
  let start: [number, number] = [0, 0];
  let points: [number, number][] = [];
  const close = () => {
    const ring = [...points, start];
    let sum = 0;
    for (const [i, [px, py]] of ring.entries()) {
      const [qx, qy] = ring[(i + 1) % ring.length] as [number, number];
      sum += px * qy - qx * py;
    }
    area += Math.abs(sum) / 2;
    points = [];
  };
  for (const [, command, rest] of path.matchAll(/([MLHVhvZz])([^MLHVhvZz]*)/g)) {
    const [first = 0, second = 0] = (rest?.match(/-?\d+(\.\d+)?/g) ?? []).map(Number);
    if (command === "M" || command === "L") [x, y] = [first, second];
    else if (command === "H") x = first;
    else if (command === "V") y = first;
    else if (command === "h") x += first;
    else if (command === "v") y += first;
    else {
      close();
      continue;
    }
    if (command === "M") start = [x, y];
    else points.push([x, y]);
    right = Math.max(right, x);
    left = Math.min(left, x);
  }
  return { area, right, left };
}

const HASHES = Array.from(
  { length: 40 },
  (_, i) => `0x${(BigInt(i + 1) * 0x9e3779b97f4a7c15f39cc0605cedc834n).toString(16).padStart(64, "0")}`,
);

describe("a streak", () => {
  it("covers exactly the share that it stands for", () => {
    for (const hash of HASHES) {
      for (const share of [0.0005, 0.004, 0.03, 0.1, 0.32, 0.5, 0.634, 0.87, 0.98, 0.9995]) {
        const { path, end } = streakFor(hash, share);
        const { area, right, left } = areaOf(path);
        expect(Math.abs(area / FIELD ** 2 - share), `${hash} at ${share}`).toBeLessThan(0.0001);
        expect(left).toBeGreaterThanOrEqual(0);
        expect(right).toBeLessThanOrEqual(FIELD);
        expect(end).toBeGreaterThanOrEqual(right - 0.01);
      }
    }
  });

  it("is always the same for one report, and another one for the next", () => {
    const [first, second] = HASHES as [string, string];
    expect(streakFor(first, 0.4)).toEqual(streakFor(first, 0.4));
    expect(streakFor(first, 0.4).path).not.toBe(streakFor(second, 0.4).path);
  });

  it("is nothing for nothing, and fills the field from the face value on", () => {
    expect(streakFor(HASHES[0] as string, 0).path).toBe("");
    expect(areaOf(streakFor(HASHES[0] as string, 1).path).area).toBe(FIELD ** 2);
    expect(streakFor(HASHES[0] as string, 7)).toEqual(streakFor(HASHES[0] as string, 1));
  });
});
