import { existsSync, readdirSync, readFileSync } from "node:fs";
import { expect, it } from "vitest";

const services = new URL("../", import.meta.url);

it("runs the tests on exactly the Node.js that every service has", () => {
  const versions = new Map<string, string[]>();
  for (const name of readdirSync(services)) {
    const file = new URL(`${name}/Dockerfile`, services);
    if (!existsSync(file)) continue;
    // The tag is a version and the system below it, such as 24.24.0-bookworm-slim.
    for (const [, version = ""] of readFileSync(file, "utf8").matchAll(/^FROM node:([^-\s]+)/gm))
      versions.set(version, [...(versions.get(version) ?? []), name]);
  }
  expect([...versions.values()].flat()).toEqual(
    expect.arrayContaining(["api", "chain", "ops", "reporter", "workbench"]),
  );
  expect([...versions.keys()], JSON.stringify([...versions])).toEqual([expect.stringMatching(/^\d+\.\d+\.\d+$/)]);
});
