import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { MARK, NAME } from "./brand";

const INK = "#171a21";
const STREAK = "#8e1b52";

const file = (width: number, body: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} 32" width="${width * 8}" height="256"><title>Kireal</title>${body}</svg>\n`;
const mark = `<path fill="${INK}" d="${MARK.upright}"/><path fill="${STREAK}" d="${MARK.streak}"/>`;
const name = `<path fill="${INK}" transform="${NAME.transform}" d="${NAME.path}"/>`;
const markInOne = `<path d="${MARK.upright}${MARK.streak}"/>`;
const nameInOne = `<path transform="${NAME.transform}" d="${NAME.path}"/>`;

// A browser tab can be light or dark, and not always as the system says. So the icon brings its own ground.
const icon = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32">
<title>Kireal</title>
<style>
.ground { fill: #f1f3f6 }
.upright { fill: ${INK} }
.streak { fill: ${STREAK} }
@media (prefers-color-scheme: dark) {
  .ground { fill: #171b24 }
  .upright { fill: #e8ebf1 }
  .streak { fill: #f48fbb }
}
</style>
<rect class="ground" width="32" height="32" rx="4"/>
<path class="upright" d="${MARK.upright}"/>
<path class="streak" d="${MARK.streak}"/>
</svg>
`;

describe("the files of the mark", () => {
  // After a change of the mark, `vitest run brand.test.ts --update` writes these files again.
  it.each([
    ["../../public/brand/mark.svg", file(32, mark)],
    ["../../public/brand/mark-one-color.svg", file(32, `<g fill="currentColor">${markInOne}</g>`)],
    ["../../public/brand/wordmark.svg", file(108, mark + name)],
    ["../../public/brand/wordmark-one-color.svg", file(108, `<g fill="currentColor">${markInOne}${nameInOne}</g>`)],
    ["../../app/icon.svg", icon],
  ])("%s is drawn from the source", async (path, content) => {
    await expect(content).toMatchFileSnapshot(path);
  });

  // The bitmaps are pictures of icon.svg in the light theme, or of mark.svg in the middle of the same ground. In each of
  // them 2 units of the mark are a whole number of pixels: 1, 2 and 3 in favicon.ico, then 8, 9, 24 and 20.
  it.each([
    ["../../app/apple-icon.png", 180],
    ["../../public/icons/192.png", 192],
    ["../../public/icons/512.png", 512],
    ["../../public/icons/maskable-512.png", 512],
  ])("%s has its size", (path, size) => {
    const bytes = readFileSync(new URL(path, import.meta.url));
    expect(bytes.toString("latin1", 1, 4)).toBe("PNG");
    expect([bytes.readUInt32BE(16), bytes.readUInt32BE(20)]).toEqual([size, size]);
  });

  it("favicon.ico has three sizes", () => {
    const bytes = readFileSync(new URL("../../app/favicon.ico", import.meta.url));
    const sizes = Array.from({ length: bytes.readUInt16LE(4) }, (_, i) => bytes.readUInt8(6 + i * 16));
    expect(sizes).toEqual([16, 32, 48]);
  });
});
