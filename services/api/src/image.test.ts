import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

const read = (path: string) => readFileSync(new URL(`../../../${path}`, import.meta.url), "utf8");
const programsIn = (text = "") => new Set(text.match(/\bdist\/[\w-]+\.js\b/g));

it("the API's image has every program that is started in it", () => {
  const image = read("services/api/Dockerfile");
  expect(image).toContain("\nRUN cd services/api && pnpm run build\n");
  const { scripts } = JSON.parse(read("services/api/package.json"));
  // Railway starts the migrations before each deployment. Without them, no new version would go live.
  const [before] = read("scripts/railway.mjs").match(/(?<=\bbefore: ")[^"]+/g) ?? [];
  expect(programsIn(before)).toEqual(new Set(["dist/migrate.js"]));
  expect(programsIn(scripts.build)).toEqual(new Set([...programsIn(image), ...programsIn(before)]));
});
