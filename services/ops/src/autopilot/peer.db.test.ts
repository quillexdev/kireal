import { opsRuns } from "@kireal/db";
import { createTestDatabase, type TestDatabase } from "@kireal/db/testing";
import { afterEach, beforeEach, describe, expect, inject, it } from "vitest";
import { type TestContext, testContext } from "../jobs/testing.ts";
import { GateError, realTokensPass, requireGate } from "./peer.ts";
import { launchRecord, otherApi } from "./testing.ts";

const COMMIT = "c".repeat(40);

let database: TestDatabase;
let other: Awaited<ReturnType<typeof otherApi>>;
let test: TestContext;
beforeEach(async () => {
  database = await createTestDatabase(inject("databaseUrl"));
  other = await otherApi();
  test = testContext(database, { APP_ENV: "production", PEER_API_URL: other.url });
});
afterEach(async () => {
  test.close();
  await other.close();
  await database.close();
});
/** The suite with real tokens has run here. */
const ran = (passed: boolean, commit = COMMIT) =>
  database.db
    .insert(opsRuns)
    .values({ command: "acceptance", commit, passed, summary: { "reports-live": [] }, finishedAt: new Date() });
/** Why the contracts can't go to mainnet, or null if they can. */
async function refusal(): Promise<string | null> {
  try {
    await requireGate(test.context);
    return null;
  } catch (error) {
    if (!(error instanceof GateError)) throw error;
    return error.message;
  }
}

describe("the permission to use real funds", () => {
  it("only comes from the test network's autopilot, and only for this version", async () => {
    await ran(true);
    expect(await refusal()).toBe("The test network's autopilot hasn't written anything yet");
    other.says.launch = launchRecord({ commit: "d".repeat(40), passed: true });
    expect(await refusal()).toBe("The test network's checks are about another version");
    other.says.launch = launchRecord({ commit: COMMIT });
    expect(await refusal()).toBe("The checks on the test network haven't all passed");
    other.says.launch = launchRecord({ commit: COMMIT, passed: true });
    expect(await refusal()).toBeNull();
    other.says.isAway = true;
    expect(await refusal()).toBe("The test network's autopilot doesn't answer");
  });

  it("ends if the newest reports about real tokens didn't pass, whatever an older run says", async () => {
    other.says.launch = launchRecord({ commit: COMMIT, passed: true });
    const missing = "The newest reports about real tokens haven't passed for this version";
    expect(await refusal()).toBe(missing);
    await ran(true, "d".repeat(40));
    expect(await refusal()).toBe(missing);
    await ran(true);
    expect(await refusal()).toBeNull();
    await ran(false);
    expect(await refusal()).toBe(missing);
    await ran(true);
    expect(await refusal()).toBeNull();
  });

  it("isn't there while the database can't say whether those reports have passed", async () => {
    other.says.launch = launchRecord({ commit: COMMIT, passed: true });
    await ran(true);
    await database.pool.query("alter table ops_runs rename to gone");
    expect(await refusal()).toBe("The database doesn't answer");
    await database.pool.query("alter table gone rename to ops_runs");
    expect(await refusal()).toBeNull();
  });

  it("isn't asked for any longer once the container stops", async () => {
    other.says.isAway = true;
    await database.pool.query("alter table ops_runs rename to gone");
    await test.stop();
    await expect(refusal()).rejects.toThrow("SIGTERM");
    await expect(realTokensPass(test.context)).rejects.toThrow("SIGTERM");
  });
});
