import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { GROUND, themeFrom } from "./theme";

const css = readFileSync(new URL("../app/globals.css", import.meta.url), "utf8");
/** Every color of the block that begins like this. */
function colorsAfter(start: string): Record<string, string> {
  const [, block = ""] = css.split(`${start} {\n`);
  const lines = block.slice(0, block.indexOf("}")).matchAll(/^ +(--[\w-]+): (.+);$/gm);
  return Object.fromEntries([...lines].map(([, name = "", value = ""]) => [name, value]));
}

describe("the themes", () => {
  const light = colorsAfter("\n:root");
  const chosen = colorsAfter('\n:root[data-theme="dark"]');

  it("have the same colors, whether the system or a visitor chose the dark one", () => {
    expect(Object.keys(chosen).length).toBeGreaterThan(10);
    expect(colorsAfter(':root:not([data-theme="light"])')).toEqual(chosen);
    expect(Object.keys(chosen)).toEqual(Object.keys(light));
  });

  it("color the browser's own bar like the page", () => {
    expect(GROUND).toEqual({ light: light["--bg"], dark: chosen["--bg"] });
  });

  it("only take a cookie that names one of them", () => {
    expect(["light", "dark", "", "Dark", undefined].map(themeFrom)).toEqual(["light", "dark", null, null, null]);
  });
});
