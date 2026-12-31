import { setTimeout as sleep } from "node:timers/promises";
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
const engines = () => new EnginesDisagree(vector("S5.snapshot"), "0x01", "OVERFLOW");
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
    expect(await raised()).toEqual(["CHECK_DIFFERS"]);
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

    expect(await run(() => Promise.reject(engines()))).toMatchObject({ error: { code: "ENGINES_DISAGREE" } });
    expect(await raised()).toEqual(["ENGINES_DISAGREE"]);
  });

  it("says in the log and in the alarm under which number the snapshot of a failure is kept", async () => {
    await run(() => Promise.reject(new KirealError("NO_POOLS")));
    await run(() => Promise.reject(engines()));
    const ids = (await failures()).map(({ id }) => id).sort((a, b) => a - b);
    expect(ids).toHaveLength(2);
    const said = lines.filter(({ text }) => text === "no report");
    expect(said.map(({ fields }) => fields.failure)).toEqual(ids);
    const [alarm] = await database.db.select().from(alarms);
    expect(alarm?.detail).toMatchObject({ token: TOKEN, quote: "ETH", b: "OVERFLOW", failure: ids[1] });
  });

  it("isn't over before its alarm is on its way, because a process that has to stop only waits for its jobs", async () => {
    const report = finished("S2");
    for (const make of [
      async () => ({ ...report, check: { ...report.check, status: "differs" as const } }),
      () => Promise.reject(engines()),
    ]) {
      const { promise, resolve } = Promise.withResolvers<boolean>();
      const raise = vi.spyOn(Alarms.prototype, "raise").mockReturnValueOnce(promise);
      let isOver = false;
      const job = run(make).then(() => {
        isOver = true;
      });
      await expect.poll(() => raise.mock.calls.length).toBe(1);
      await sleep(100);
      expect(isOver).toBe(false);
      resolve(false);
      await job;
      raise.mockRestore();
    }
  });

  it("has a quiet time for the alarms of each token, so that one doesn't hide another", async () => {
    const raise = vi.spyOn(Alarms.prototype, "raise");
    const report = finished("S2");
    await run(async () => ({ ...report, check: { ...report.check, status: "differs" } }));
    await run(() => Promise.reject(engines()));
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
      ["error", "couldn't store the failure"],
      ["error", "no report"],
    ]);
    expect(lines[1]?.fields).toMatchObject({ code: "INTERNAL", failure: null, err: expect.any(Error) });
  });
});
