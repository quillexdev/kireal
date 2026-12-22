import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import release from "../../../engine/release.json" with { type: "json" };
import { verdictSchema } from "./schemas.ts";
import { exactly } from "./testing.ts";

describe("the verdict on the engine", () => {
  // The website and /v1/status show it, and anybody can compare it with the file in the release.
  const file = readFileSync(new URL("../../../engine/verdict.json", import.meta.url));

  it("is the file that was released, byte for byte", () => {
    expect(createHash("sha256").update(file).digest("hex")).toBe(release.verdict.sha256);
  });

  it("is about the program that was released", () => {
    const { engineSha256, version, level, sourceCommit } = exactly(verdictSchema, JSON.parse(file.toString("utf8")));
    expect({ engineSha256, version, level, sourceCommit }).toEqual({
      engineSha256: release.engine.sha256,
      version: release.version,
      level: release.level,
      sourceCommit: release.sourceCommit,
    });
  });
});
