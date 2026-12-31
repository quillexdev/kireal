import { describe, expect, it } from "vitest";
import { ratioOf, share } from "./format";

describe("parts of a whole, for drawing", () => {
  it("goes above 1 if the part is worth more, and a picture ends at the whole", () => {
    expect(ratioOf(1n, 4n)).toBe(0.25);
    expect(ratioOf(26n, 25n)).toBe(1.04);
    expect(share(1n, 4n)).toBe(0.25);
    expect(share(26n, 25n)).toBe(1);
  });

  it("is nothing without a whole", () => {
    for (const draw of [ratioOf, share]) expect([draw(5n, 0n), draw(0n, 5n), draw(-1n, 5n)]).toEqual([0, 0, 0]);
  });
});
