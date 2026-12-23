import { readFile } from "node:fs/promises";
import { expect, test } from "vitest";

const read = (name: string) => readFile(new URL(name, import.meta.url));

test("the stylesheet holds the font", async () => {
  const [, text = ""] = /url\("data:font\/woff2;base64,([^"]+)"\)/.exec(`${await read("instrument-sans.css")}`) ?? [];
  const font = await read("instrument-sans.woff2");
  expect(font.equals(Buffer.from(text, "base64"))).toBe(true);
});
