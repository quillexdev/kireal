import { describe, expect, it } from "vitest";
import { lookAt } from "./look.ts";
import type { Site } from "./site.ts";

/** A site whose pages can't be opened at these widths. The others have nothing wrong. */
const brokenAt = (...widths: readonly number[]) =>
  ({
    visit: async ({ width }: { readonly width: number }) => {
      if (widths.includes(width)) throw new Error("the server gave up");
    },
  }) as unknown as Site;
const place = { name: "locks", path: "/locks" };

describe("a look at a page", () => {
  it("finds nothing if nothing is wrong", async () => {
    expect(await lookAt(brokenAt(), place)).toEqual({ access: [], touch: [], layout: [] });
  });

  it("that fails is a problem for every case that relies on it", async () => {
    const phone = "locks at 360 px: the server gave up";
    expect(await lookAt(brokenAt(360), place)).toEqual({ access: [phone], touch: [phone], layout: [phone] });
  });

  it("only measures what a finger needs on a phone", async () => {
    const [tablet, screen] = [768, 1920].map((width) => `locks at ${width} px: the server gave up`);
    expect(await lookAt(brokenAt(768, 1920), place)).toEqual({
      access: [tablet, screen],
      touch: [],
      layout: [tablet, screen],
    });
  });
});
