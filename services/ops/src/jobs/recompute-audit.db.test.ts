import { once } from "node:events";
import { readFileSync } from "node:fs";
import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { reports } from "@kireal/db";
import { createTestDatabase, type TestDatabase } from "@kireal/db/testing";
import { type Hex, keccak256 } from "@kireal/engine";
import { SIGNATURE_HEADER } from "@kireal/service-shared/signature";
import { toHex } from "viem";
import { afterEach, beforeEach, describe, expect, inject, it } from "vitest";
import { recomputeAudit as command } from "../commands/recompute-audit.ts";
import { recomputeAudit } from "./recompute-audit.ts";
import { type TestContext, testContext } from "./testing.ts";

const NAMES = ["S1", "S2", "S3", "S4", "S5", "S6", "S7"] as const;
const DAY_MS = 86_400_000;
const vector = (name: string) =>
  new Uint8Array(readFileSync(new URL(`../../../../engine/vectors/${name}`, import.meta.url)));

let database: TestDatabase;
let test: TestContext;
let server: Server;
/** What the public API serves, by path. */
let files: Map<string, Uint8Array>;
let asked: { readonly path: string; readonly headers: IncomingHttpHeaders }[];
beforeEach(async () => {
  files = new Map();
  asked = [];
  server = createServer((request, response) => {
    const { url: path = "", headers } = request;
    asked.push({ path, headers });
    const file = files.get(path);
    if (file) {
      response.end(file);
      return;
    }
    const error = { code: "REPORT_NOT_FOUND", message: "There is no such report.", requestId: "1" };
    response.writeHead(404, { "Content-Type": "application/json" }).end(JSON.stringify({ error }));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  database = await createTestDatabase(inject("databaseUrl"));
  test = testContext(database, { PUBLIC_API_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}` });
});
afterEach(async () => {
  test.close();
  await database.close();
  server.closeAllConnections();
  server.close();
});

async function store(hashes: readonly Hex[], ageMs = 2 * DAY_MS): Promise<void> {
  const row = {
    token: toHex(7, { size: 20 }),
    quote: "ETH",
    blockNumber: 1n,
    blockTime: 1_800_000_000,
    snapshotHash: toHex(1, { size: 32 }),
    // The audit reads what the API says, and nothing else.
    snapshotGzip: new Uint8Array(),
    resultGzip: new Uint8Array(),
    rawBytes: 0,
    sellable: 1n,
    face: 1n,
    exitFull: 1n,
    exitFullKnown: true,
    chainCheck: "match",
    checks: [],
    meta: {},
    createdAt: new Date(Date.now() - ageMs),
  } as const;
  await database.db.insert(reports).values(hashes.map((hash) => ({ ...row, hash })));
}
const pathOf = (hash: Hex, file: string) => `/v1/reports/${hash}/${file}`;
/** Publishes the files of a vector, and returns the hash of this report. */
function publish(name: string, snapshot = vector(`${name}.snapshot`), result = vector(`${name}.result`)): Hex {
  const hash = keccak256(result);
  files.set(pathOf(hash, "snapshot"), snapshot);
  files.set(pathOf(hash, "result"), result);
  return hash;
}
const changed = (bytes: Uint8Array) => bytes.map((byte, i) => (i === bytes.length - 2 ? byte ^ 1 : byte));
const downloaded = () =>
  [...new Set(asked.map(({ path }) => path.split("/")[3] as Hex))].sort((a, b) => (a < b ? -1 : 1));

describe("the recompute audit", () => {
  it("passes if the engine makes the same files again", async () => {
    const hashes = NAMES.map((name) => publish(name));
    await store(hashes);
    expect(await recomputeAudit(test.context)).toEqual({
      passed: true,
      summary: { matched: 7, run: 7, unreachable: 0, mismatched: [] },
    });
    expect(asked.map(({ path }) => path).sort()).toEqual([...files.keys()].sort());
    // The API doesn't limit requests that it knows.
    expect(asked.every(({ headers }) => SIGNATURE_HEADER.toLowerCase() in headers)).toBe(true);
    expect([await test.raised(), test.lines]).toEqual([[], []]);
  });

  it("only looks at reports that are older than a day, or than what it's told", async () => {
    const [old, young] = [publish("S1"), publish("S2")];
    await store([old], DAY_MS + 60_000);
    await store([young], DAY_MS - 60_000);
    expect((await recomputeAudit(test.context)).summary).toMatchObject({ matched: 1, run: 1 });
    expect(downloaded()).toEqual([old]);
    expect((await command(test.context, [])).summary).toMatchObject({ matched: 1, run: 1 });
    expect((await command(test.context, ["3600"])).summary).toMatchObject({ matched: 2, run: 2 });
    expect((await command(test.context, ["259200"])).summary).toMatchObject({ matched: 0, run: 0 });
    for (const age of ["", "1h", "-1"]) {
      expect(() => command(test.context, [age])).toThrow("Usage: recompute-audit [minimum age in seconds]");
    }
  });

  it("passes without any report", async () => {
    expect(await recomputeAudit(test.context)).toEqual({
      passed: true,
      summary: { matched: 0, run: 0, unreachable: 0, mismatched: [] },
    });
  });

  it("raises an alarm for every report that isn't the same any more", async () => {
    const wrong = [
      // The engine makes something else of this snapshot.
      publish("S1", vector("S2.snapshot")),
      // The engine refuses it.
      publish("S3", changed(vector("S3.snapshot"))),
      publish("S4", new Uint8Array()),
    ];
    const [good, damaged] = [publish("S5"), publish("S6")];
    // Its hash is still right, but the file isn't what the hash is about.
    files.set(pathOf(damaged, "result"), changed(vector("S6.result")));
    // Both files are fine, but they belong to another report.
    const swapped = toHex(99, { size: 32 });
    files.set(pathOf(swapped, "snapshot"), vector("S7.snapshot"));
    files.set(pathOf(swapped, "result"), vector("S7.result"));
    wrong.push(damaged, swapped);
    await store([...wrong, good]);

    const { passed, summary } = await recomputeAudit(test.context);
    expect(passed).toBe(false);
    expect(summary).toMatchObject({ matched: 1, run: 6, unreachable: 0 });
    const mismatched = summary.mismatched as Hex[];
    expect([...mismatched].sort()).toEqual([...wrong].sort());
    expect(await test.raised()).toEqual([
      { name: "RECOMPUTE_MISMATCH", times: 1, detail: { matched: 1, run: 6, mismatched: mismatched.join(" ") } },
    ]);
  });
});

describe("a report that can't be downloaded", () => {
  it("isn't a difference, and doesn't count", async () => {
    const hashes = NAMES.map((name) => publish(name));
    await store(hashes);
    for (const [i, name] of (["snapshot", "result", "result"] as const).entries()) {
      files.delete(pathOf(hashes[i] as Hex, name));
    }
    expect(await recomputeAudit(test.context)).toEqual({
      passed: true,
      summary: { matched: 4, run: 4, unreachable: 3, mismatched: [] },
    });
    expect(test.lines).toHaveLength(3);
    expect(test.lines[0]).toContain("warn couldn't download a report");
  });

  it("fails the audit if there are too many of them", async () => {
    const hashes = [publish("S1"), publish("S2")];
    await store(hashes);
    files.delete(pathOf(hashes[1] as Hex, "result"));
    expect(await recomputeAudit(test.context)).toEqual({
      passed: false,
      summary: { matched: 1, run: 1, unreachable: 1, mismatched: [] },
    });
    server.closeAllConnections();
    server.close();
    expect(await recomputeAudit(test.context)).toEqual({
      passed: false,
      summary: { matched: 0, run: 0, unreachable: 2, mismatched: [] },
    });
    expect(await test.raised()).toEqual([]);
  });

  it("means nothing if the process has to stop", async () => {
    await store([publish("S1"), publish("S2")]);
    server.prependListener("request", () => void test.stop());
    await expect(recomputeAudit(test.context)).rejects.toThrow("SIGTERM");
    expect(test.lines).toEqual([]);
  });
});

it("chooses twenty different reports, and gives each one the same chance", async () => {
  const hashes = Array.from({ length: 50 }, (_, i) => toHex(i + 1, { size: 32 }));
  await store(hashes);
  const times = new Map<Hex, number>();
  const rounds = 200;
  for (let i = 0; i < rounds; i++) {
    asked = [];
    // Nothing is published, so every download fails at once.
    expect((await recomputeAudit(test.context)).summary).toMatchObject({ run: 0, unreachable: 20 });
    const chosen = downloaded();
    expect(chosen).toHaveLength(20);
    for (const hash of chosen) times.set(hash, (times.get(hash) ?? 0) + 1);
  }
  // On average 80 times. Being off by 42 is more than six times the usual deviation.
  expect(times.size).toBe(50);
  for (const count of times.values()) expect(Math.abs(count - 80)).toBeLessThan(42);
});
