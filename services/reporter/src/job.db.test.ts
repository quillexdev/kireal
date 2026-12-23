import { alarms, reportFailures, reportStages, reports } from "@kireal/db";
import { createTestDatabase, type TestDatabase } from "@kireal/db/testing";
import { KirealError } from "@kireal/engine";
import { Alarms } from "@kireal/service-shared/alarms";
import type { Log } from "@kireal/service-shared/log";
import { afterEach, beforeEach, describe, expect, inject, it, vi } from "vitest";
import { type JobOptions, runJob } from "./job.ts";
import { EnginesDisagree, type FinishedReport } from "./pipeline.ts";
import { ETH_REPORT, finished, TOKEN, vector } from "./testing.ts";

const ID = "0190a0b0-0000-7000-8000-000000000001";
let database: TestDatabase;
let lines: { level: string; text: string; fields: Record<string, unknown> }[];
beforeEach(async () => {
  database = await createTestDatabase(inject("databaseUrl"));
  lines = [];
});
afterEach(async () => {
  vi.restoreAllMocks();
  await database.close();
});

const run = (make: JobOptions["make"]) => {
  const write = (level: string) => (fields: Record<string, unknown>, text: string) =>
    void lines.push({ level, text, fields });
  const log = { info: write("info"), warn: write("warn"), error: write("error") } as unknown as Log;
  Object.assign(log, { child: () => log });
  const { db } = database;
  return runJob({ db, log, alarms: new Alarms("staging", log, db, undefined), make }, ID, ETH_REPORT);
};
const raised = async () => (await database.db.select().from(alarms)).map(({ name }) => name);
const failures = () => database.db.select().from(reportFailures);

describe("a job", () => {
  it("ends with a stored report, and has written every stage before that", async () => {
    const report = finished("S2");
    const outcome = await run(async (request, onStage) => {
      expect(request).toEqual(ETH_REPORT);
      onStage("reading", null);
      onStage("reading", 5n);
      onStage("computing", 5n);
      onStage("checking", 5n);
      return report;
    });
    expect(outcome).toEqual({ hash: report.hash });
    expect((await database.db.select().from(reports)).map(({ hash }) => hash)).toEqual([report.hash]);
    expect(await database.db.select().from(reportStages)).toMatchObject([{ jobId: ID, stage: "checking" }]);
    expect(lines.map(({ level, text }) => [level, text])).toEqual([["info", "report"]]);
    expect([await raised(), await failures()]).toEqual([[], []]);
  });

  it("raises an alarm for a report that differs from Uniswap, and publishes it all the same", async () => {
    const report = finished("S2");
    const differs: FinishedReport = { ...report, check: { ...report.check, status: "differs" } };
    expect(await run(async () => differs)).toEqual({ hash: report.hash });
    await expect.poll(raised).toEqual(["CHECK_DIFFERS"]);
    expect(await database.db.select().from(reports)).toMatchObject([{ chainCheck: "differs" }]);
  });

  it("gives the reason if there is no report, and keeps it", async () => {
    const detail = { quote: "ETH", v2Pair: null, refused: 2 };
    expect(await run(() => Promise.reject(new KirealError("NO_POOLS", detail)))).toEqual({
      error: { code: "NO_POOLS", detail },
    });
    expect(await failures()).toMatchObject([{ token: TOKEN, quote: "ETH", code: "NO_POOLS", detail }]);
    // It's a fact about the token, and nothing that we have to look into.
    expect(lines.map(({ level, text }) => [level, text])).toEqual([["info", "no report"]]);

    const engines = new EnginesDisagree(vector("S5.snapshot"), "0x01", "OVERFLOW");
    expect(await run(() => Promise.reject(engines))).toMatchObject({ error: { code: "ENGINES_DISAGREE" } });
    await expect.poll(raised).toEqual(["ENGINES_DISAGREE"]);
  });

  it("has a quiet time for the alarms of each token, so that one doesn't hide another", async () => {
    const raise = vi.spyOn(Alarms.prototype, "raise");
    const report = finished("S2");
    await run(async () => ({ ...report, check: { ...report.check, status: "differs" } }));
    await run(() => Promise.reject(new EnginesDisagree(vector("S5.snapshot"), "0x01", "OVERFLOW")));
    expect(raise.mock.calls.map(([name, , about]) => [name, about])).toEqual([
      ["CHECK_DIFFERS", TOKEN],
      ["ENGINES_DISAGREE", TOKEN],
    ]);
  });

  it("gives an answer to an error that nobody expected, and says in the log what it was", async () => {
    const bug = new TypeError("Cannot read properties of undefined");
    // An engine's own code isn't one that the API knows.
    for (const cause of [bug, new KirealError("BAD_LIQUIDITY")]) {
      lines = [];
      expect(await run(() => Promise.reject(cause))).toEqual({ error: { code: "INTERNAL", detail: {} } });
      expect(lines).toMatchObject([{ level: "error", text: "no report", fields: { code: "INTERNAL", err: cause } }]);
    }
    expect((await failures()).map(({ code }) => code)).toEqual(["INTERNAL", "INTERNAL"]);
  });

  it("does the same if the database doesn't take the report", async () => {
    await database.pool.query("alter table reports add constraint none check (false)");
    expect(await run(async () => finished("S2"))).toEqual({ error: { code: "INTERNAL", detail: {} } });
    expect(await failures()).toMatchObject([{ code: "INTERNAL" }]);
    expect(lines).toMatchObject([{ level: "error", text: "no report", fields: { err: expect.any(Error) } }]);

    // Nor the failure. The visitor still gets an answer, and the log has both reasons.
    await database.pool.query("alter table report_failures add constraint none check (false) not valid");
    lines = [];
    expect(await run(async () => finished("S2"))).toEqual({ error: { code: "INTERNAL", detail: {} } });
    expect(lines.map(({ level, text }) => [level, text])).toEqual([
      ["error", "no report"],
      ["error", "couldn't store the failure"],
    ]);
  });
});
