import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { reportFailures } from "@kireal/db";
import { createTestDatabase, type TestDatabase } from "@kireal/db/testing";
import type { Address } from "@kireal/engine";
import { afterEach, beforeEach, describe, expect, inject, it } from "vitest";
import { type TestContext, testContext } from "../jobs/testing.ts";
import { failureSnapshot } from "./failure-snapshot.ts";

const SNAPSHOT = readFileSync(new URL("../../../../engine/vectors/S5.snapshot", import.meta.url));
const token = `0x${"7".repeat(40)}` as Address;

let database: TestDatabase;
let test: TestContext;
beforeEach(async () => {
  database = await createTestDatabase(inject("databaseUrl"));
  test = testContext(database);
});
afterEach(async () => {
  test.close();
  await database.close();
});

/** Stores failures as the reporter does. */
async function failed(...failures: { readonly code: string; readonly detail: Record<string, unknown> }[]) {
  const rows = failures.map((failure) => ({ token, quote: "ETH" as const, ...failure }));
  await database.db.insert(reportFailures).values(rows);
}
const disagreement = (snapshot: Uint8Array) => ({
  code: "ENGINES_DISAGREE",
  detail: { a: "0xaa", b: "0xbb", snapshotGzip: gzipSync(snapshot).toString("base64") },
});
const run = async (...args: string[]) => (await failureSnapshot(test.context, args)).summary;

describe("the snapshot of a failure", () => {
  it("comes back exactly as the engines had it, with what is known about the failure", async () => {
    await failed(disagreement(SNAPSHOT), disagreement(new Uint8Array([0, 255, 10])));
    const file = join(test.folder, "snapshots", "1.snapshot");
    const summary = await run("1");
    expect(summary).toMatchObject({ file, id: 1, token, quote: "ETH", code: "ENGINES_DISAGREE" });
    expect(summary).toMatchObject({ at: expect.any(Date), detail: { a: "0xaa", b: "0xbb" } });
    expect(test.lines.join()).toContain("node scripts/ops.mjs staging --get snapshots <folder>");
    expect(readFileSync(file).equals(SNAPSHOT)).toBe(true);
    // It would fill the whole log.
    expect(JSON.stringify(summary)).not.toContain("snapshotGzip");
    await run("2");
    expect([...readFileSync(join(test.folder, "snapshots", "2.snapshot"))]).toEqual([0, 255, 10]);
  });

  it("is the newest one with `latest`, whatever else has failed since", async () => {
    await expect(run("latest")).rejects.toThrow("No failure with a snapshot is left");
    await failed(disagreement(new Uint8Array([1])), disagreement(new Uint8Array([2])));
    await failed({ code: "UPSTREAM_UNAVAILABLE", detail: {} });
    expect(await run("latest")).toMatchObject({ id: 2 });
    expect(readdirSync(join(test.folder, "snapshots"))).toEqual(["2.snapshot"]);
  });

  it("isn't there for other failures, which are described all the same", async () => {
    await failed({ code: "REPORT_TIMEOUT", detail: { stage: "reading" } });
    await expect(run("1")).rejects.toThrow("Failure 1 has no snapshot");
    expect(test.lines.join()).toContain("stage: 'reading'");
    await expect(run("2")).rejects.toThrow("No failure 2 is left. They are kept for 30 days");
    for (const args of [[], ["../1"], ["newest"], ["-1"]]) {
      await expect(run(...args)).rejects.toThrow("Usage: failure-snapshot <id | latest>");
    }
    expect(existsSync(join(test.folder, "snapshots"))).toBe(false);
  });
});
