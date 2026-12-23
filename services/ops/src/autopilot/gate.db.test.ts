import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createTestDatabase, type TestDatabase } from "@kireal/db/testing";
import { afterEach, beforeEach, describe, expect, inject, it } from "vitest";
import type { OpsContext } from "../context.ts";
import { type Evidence, type GateItem, gateItems, itemOf, type Seen, storeEvidence } from "./gate.ts";

const COMMIT = "c".repeat(40);
const OTHER = "d".repeat(40);

let database: TestDatabase;
let contracts: string;
beforeEach(async () => {
  database = await createTestDatabase(inject("databaseUrl"));
  contracts = mkdtempSync(join(tmpdir(), "gate-"));
  for (const name of ["KirealMath", "KirealLocks", "KirealReports"]) compiled(name, ["MIT", "MIT"]);
});
afterEach(async () => {
  rmSync(contracts, { recursive: true });
  await database.close();
});

/** Writes what the compiler says about the sources of a contract. */
function compiled(name: string, licenses: readonly (string | undefined)[]) {
  const sources = Object.fromEntries(licenses.map((license, i) => [`${i}.sol`, { license }]));
  mkdirSync(join(contracts, "out", `${name}.sol`), { recursive: true });
  writeFileSync(join(contracts, "out", `${name}.sol`, `${name}.json`), JSON.stringify({ metadata: { sources } }));
}
const context = () => ({ database, env: { APP_COMMIT: COMMIT, CONTRACTS_DIR: contracts } }) as unknown as OpsContext;

const IDS = ["rehearsal", "live", "contracts", "review", "backup"] as const;
const evidence = (commit = COMMIT, failed = ""): Evidence => ({
  commit,
  items: Object.fromEntries(
    IDS.map((id) => [id, { passed: id !== failed, detail: `Report about ${id}` }]),
  ) as Evidence["items"],
});
const production = (commit = COMMIT, failed = "") => ({
  commit,
  items: (["live", "nodes"] as const).map((id) => itemOf(id, id !== failed, `Production about ${id}`)),
});
const SEEN: Seen = { testnet: "5 suites", watch: "24 audits", production: production() };
const failedIn = (items: readonly GateItem[]) => items.filter(({ passed }) => !passed).map(({ id }) => id);

describe("the checks for mainnet", () => {
  it("all pass when everything was proved for this version", async () => {
    await storeEvidence(context(), evidence());
    const items = await gateItems(context(), SEEN);
    expect(failedIn(items)).toEqual([]);
    expect(items.map(({ id }) => id)).toEqual([
      "rehearsal",
      "live",
      "testnet",
      "contracts",
      "review",
      "watch",
      "nodes",
      "backup",
      "license",
    ]);
    // Made twice, with other tokens.
    expect(items[1]?.detail).toBe("Report about live. Production about live");
  });

  it("fail one by one with what they depend on", async () => {
    for (const id of IDS) {
      await storeEvidence(context(), evidence(COMMIT, id));
      expect(failedIn(await gateItems(context(), SEEN))).toEqual([id]);
    }
    await storeEvidence(context(), evidence());
    expect(failedIn(await gateItems(context(), { ...SEEN, testnet: null }))).toEqual(["testnet"]);
    expect(failedIn(await gateItems(context(), { ...SEEN, watch: null }))).toEqual(["watch"]);
    for (const id of ["live", "nodes"]) {
      expect(failedIn(await gateItems(context(), { ...SEEN, production: production(COMMIT, id) }))).toEqual([id]);
    }
    for (const license of ["BUSL-1.1", undefined]) {
      compiled("KirealLocks", ["MIT", license]);
      expect(failedIn(await gateItems(context(), SEEN))).toEqual(["license"]);
    }
  });

  it("don't count what was proved for another version, or not at all", async () => {
    expect(failedIn(await gateItems(context(), SEEN))).toEqual([...IDS]);
    await storeEvidence(context(), evidence(OTHER));
    expect(failedIn(await gateItems(context(), SEEN))).toEqual([...IDS]);
    await storeEvidence(context(), evidence());
    for (const seen of [null, production(OTHER), { commit: COMMIT, items: [] }]) {
      expect(failedIn(await gateItems(context(), { ...SEEN, production: seen }))).toEqual(["live", "nodes"]);
    }
  });
});
