import { MAINNET } from "@kireal/chain";
import { reportFailures, reportStages, reports, settings } from "@kireal/db";
import { createTestDatabase, type TestDatabase } from "@kireal/db/testing";
import { type Address, API_CODES, type ApiCode } from "@kireal/engine";
import type { Log } from "@kireal/service-shared/log";
import { jobKey, migrateQueue, openQueue, REPORT_QUEUE, type ReportJob } from "@kireal/service-shared/queue";
import { eq, sql } from "drizzle-orm";
import type { PgBoss } from "pg-boss";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { z } from "zod";
import type { AppContext } from "./context.ts";
import { reportQueue } from "./queue.ts";
import { hash as hashSchema, jobSchema } from "./schemas.ts";
import {
  address,
  askFor,
  BAD_REQUEST,
  exactly,
  hash,
  read,
  refusal,
  reportRow,
  type Sent,
  send,
  signed,
  testApi,
  USDG,
  upper,
  WETH,
} from "./testing.ts";

let database: TestDatabase;
let boss: PgBoss;
beforeAll(async () => {
  database = await createTestDatabase(inject("databaseUrl"));
  const log = { warn() {} } as unknown as Log;
  await migrateQueue(database.url, { name: "migrate", log });
  // Nobody works on the queue, except for these tests.
  boss = await openQueue(database.url, { name: "api", log, role: "send" });
});
afterAll(async () => {
  await boss.stop({ graceful: false });
  await database.close();
});
const api = (changes: Partial<AppContext> = {}) => testApi(database.db, { queue: reportQueue(boss), ...changes }).app;

/** The job that an answer names, which has to be about a new report. */
async function jobIn(answer: Promise<Response>): Promise<string> {
  const response = await answer;
  expect(response.status).toBe(202);
  expect(response.headers.get("Cache-Control")).toBe("no-store");
  return exactly(z.object({ jobId: z.uuid() }), await response.json()).jobId;
}
/** The hash that an answer gives, which has to be about a report that is already there. */
async function hashIn(answer: Promise<Response>) {
  const response = await answer;
  expect(response.status).toBe(200);
  expect(response.headers.get("Cache-Control")).toBe("no-store");
  return exactly(z.object({ hash: hashSchema }), await response.json()).hash;
}
/** Takes the next job from the queue, as the reporter does. */
async function take() {
  const [job] = await boss.fetch<ReportJob>(REPORT_QUEUE);
  if (!job) throw new Error("The queue is empty");
  return job;
}
const finish = (id: string, outcome: object | null) => boss.complete(REPORT_QUEUE, id, outcome);
let tokens = 0x7000;
const newToken = () => address(tokens++);
const secondsAgo = (seconds: number) => sql`now() - make_interval(secs => ${seconds})`;
const noPools = (quote: string) => ({
  status: 422,
  code: "NO_POOLS",
  message: `We found no Uniswap v3 or v4 pool that buys this token for ${quote}, so there's nothing to measure.`,
});

describe("asking for a report", () => {
  it("gives one of the last 30 seconds to everybody", async () => {
    const app = api();
    const token = `0x${"ab".repeat(20)}` as Address;
    const age = (n: number, seconds: number) =>
      database.db
        .update(reports)
        .set({ createdAt: secondsAgo(seconds) })
        .where(eq(reports.hash, hash(n)));
    await database.db.insert(reports).values([reportRow(1, { token }), reportRow(2, { token })]);
    await Promise.all([age(1, 29), age(2, 31)]);
    expect(await hashIn(askFor(app, token, "ETH"))).toBe(hash(1));
    expect(await hashIn(askFor(app, upper(token), "ETH"))).toBe(hash(1));
    // The one with the newest block, if there are two.
    await age(2, 1);
    expect(await hashIn(askFor(app, token, "ETH"))).toBe(hash(2));
    // It says nothing about the other asset.
    const other = await jobIn(askFor(app, token, "USDG"));
    await Promise.all([age(1, 31), age(2, 31)]);
    const job = await jobIn(askFor(app, token, "ETH"));
    expect(job).not.toBe(other);
    for (const id of [(await take()).id, (await take()).id]) await finish(id, { hash: hash(1) });
  });

  it("gives a large one for longer: a second for every 600 bytes", async () => {
    const app = api();
    const files = { snapshotGzip: new Uint8Array(59_000), resultGzip: new Uint8Array(1_000) };
    const [young, old] = [newToken(), newToken()];
    await database.db.insert(reports).values([
      { ...reportRow(11, { token: young, ...files }), createdAt: secondsAgo(98) },
      { ...reportRow(12, { token: old, ...files }), createdAt: secondsAgo(101) },
    ]);
    expect(await hashIn(askFor(app, young, "ETH"))).toBe(hash(11));
    await jobIn(askFor(app, old, "ETH"));
    await finish((await take()).id, { hash: hash(12) });
  });

  it("has one job at a time for a token and an asset", async () => {
    const app = api();
    const token = `0x${"cd".repeat(20)}` as Address;
    const together = await Promise.all(Array.from({ length: 20 }, () => jobIn(askFor(app, token, "ETH"))));
    const id = together[0] as string;
    expect(new Set(together)).toEqual(new Set([id]));
    expect(await jobIn(askFor(app, upper(token), "ETH"))).toBe(id);

    const job = await take();
    expect([job.id, job.data]).toEqual([id, { token, quote: "ETH" }]);
    // While it runs, a request for the other asset is a job of its own.
    expect(await jobIn(askFor(app, token, "ETH"))).toBe(id);
    const other = await jobIn(askFor(app, token, "USDG"));
    expect(other).not.toBe(id);
    expect((await take()).data).toEqual({ token, quote: "USDG" });
    expect(await jobIn(askFor(app, token, "USDG"))).toBe(other);

    await finish(id, { hash: hash(3) });
    const next = await jobIn(askFor(app, token, "ETH"));
    expect(next).not.toBe(id);
    expect((await take()).id).toBe(next);
    // A report that couldn't be made may be asked for again too.
    await finish(next, { error: { code: "NO_POOLS", detail: { quote: "ETH", v2Pair: null } } });
    const last = await jobIn(askFor(app, token, "ETH"));
    expect([id, next]).not.toContain(last);
    for (const left of [other, (await take()).id]) await finish(left, { hash: hash(3) });
  });

  it("gives the report of a job that ends while somebody asks", async () => {
    const token = newToken();
    const queue = reportQueue(boss);
    const running = async (job: ReportJob) => {
      // The last moment at which it can end. Its report is there already.
      await database.db.insert(reports).values(reportRow(21, { token }));
      return queue.running(job);
    };
    expect(await hashIn(askFor(api({ queue: { ...queue, running } }), token, "ETH"))).toBe(hash(21));
  });

  it("makes one job for each token, however many ask and however fast it's done", async () => {
    const app = api();
    const wanted = Array.from({ length: 10 }, newToken);
    const made: Address[] = [];
    let isOver = false;
    const reporter = async () => {
      for (;;) {
        const [job] = await boss.fetch<ReportJob>(REPORT_QUEUE);
        if (job) {
          const n = 100 + made.push(job.data.token);
          await database.db.insert(reports).values(reportRow(n, { token: job.data.token }));
          await finish(job.id, { hash: hash(n) });
        } else if (isOver) return;
      }
    };
    const seen = new Set<number>();
    const visitor = async (first: number) => {
      for (let i = 0; i < 20; i++) {
        const { status } = await askFor(app, wanted[(first + i) % wanted.length] as Address, "ETH");
        seen.add(status);
      }
    };
    const visitors = Promise.all(Array.from({ length: 40 }, (_, i) => visitor(i))).finally(() => {
      isOver = true;
    });
    await Promise.all([visitors, reporter()]);
    expect([...made].sort()).toEqual([...wanted].sort());
    expect([...seen].sort()).toEqual([200, 202]);
  });

  it("refuses to sell an asset for itself, and assets that the chain doesn't have", async () => {
    const app = api();
    expect(await refusal(askFor(app, WETH, "ETH"))).toEqual(noPools("ETH"));
    expect(await refusal(askFor(app, upper(WETH), "ETH"))).toEqual(noPools("ETH"));
    expect(await refusal(askFor(app, address(0), "ETH"))).toEqual(noPools("ETH"));
    expect(await refusal(askFor(app, USDG, "USDG"))).toEqual(noPools("USDG"));
    const testnet = { ...MAINNET, uniswap: { ...MAINNET.uniswap, usdg: null } };
    expect(await refusal(askFor(api({ chain: testnet }), newToken(), "USDG"))).toEqual(noPools("USDG"));
    // Each of the two can be sold for the other one.
    await jobIn(askFor(app, WETH, "USDG"));
    await jobIn(askFor(app, USDG, "ETH"));
    for (const { id } of [await take(), await take()]) await finish(id, { hash: hash(4) });
  });

  it("refuses a request that isn't complete and correct", async () => {
    const app = api();
    const token = newToken();
    const good = JSON.stringify({ quote: "ETH" });
    const post = (sent: Sent, about: string = token) =>
      send(app, `/v1/tokens/${about}/reports`, {
        method: "POST",
        ...sent,
        headers: { "Content-Type": "application/json", ...sent.headers },
      });
    for (const body of [
      undefined,
      "",
      "{",
      '{"quote":"ETH"',
      "null",
      "[]",
      '"ETH"',
      "{}",
      '{"quote":null}',
      '{"quote":"eth"}',
      '{"quote":"BTC"}',
      '{"quote":["ETH"]}',
    ]) {
      expect(await refusal(post(body === undefined ? {} : { body })), body).toEqual(BAD_REQUEST);
    }
    for (const type of ["", "text/plain", "application/x-www-form-urlencoded", "multipart/form-data"]) {
      expect(await refusal(post({ body: good, headers: { "Content-Type": type } })), type).toEqual(BAD_REQUEST);
    }
    for (const wrong of ["0x12", `${token}0`, "0x", "WETH", `0x${"g".repeat(40)}`]) {
      expect(await refusal(post({ body: good }, wrong)), wrong).toEqual(BAD_REQUEST);
    }
    // Neither an honest length nor a missing one lets a large body through.
    const filled = (bytes: number) => JSON.stringify({ quote: "ETH", more: "x".repeat(bytes - 25) });
    expect(filled(4_096)).toHaveLength(4_096);
    expect(await refusal(post({ body: filled(4_097) }))).toEqual(BAD_REQUEST);
    expect(await refusal(post({ body: good, headers: { "Content-Length": "4097" } }))).toEqual(BAD_REQUEST);
    expect(await boss.findJobs(REPORT_QUEUE, { where: { singletonKey: jobKey({ token, quote: "ETH" }) } })).toEqual([]);

    const type = { "Content-Type": "application/json; charset=utf-8" };
    const id = await jobIn(post({ body: filled(4_096), headers: type }));
    await finish((await take()).id, { hash: hash(4) });
    expect((await read(app, `/v1/jobs/${id}`, jobSchema)).state).toBe("done");
  });

  it("is only for Kireal itself until production opens", async () => {
    const app = api({ env: "production" });
    const token = newToken();
    const path = `/v1/tokens/${token}/reports`;
    const closed = { status: 404, code: "NOT_FOUND", message: "There's nothing at this address." };
    expect(await refusal(askFor(app, token, "ETH"))).toEqual(closed);
    const id = await jobIn(askFor(app, token, "ETH", signed("POST", path)));
    // A signature is for one address only.
    expect(await refusal(askFor(app, newToken(), "ETH", signed("POST", path)))).toEqual(closed);
    // Reading is open to everybody.
    expect((await read(app, `/v1/jobs/${id}`, jobSchema)).state).toBe("queued");

    await database.db.insert(settings).values({ key: "site_open", value: false });
    expect(await refusal(askFor(app, token, "ETH"))).toEqual(closed);
    await database.db.update(settings).set({ value: true }).where(eq(settings.key, "site_open"));
    expect(await jobIn(askFor(app, token, "ETH"))).toBe(id);
    await database.db.delete(settings);
    await finish((await take()).id, { hash: hash(5) });
  });
});

describe("the daily limit", () => {
  it("counts what was made since midnight UTC, whether it worked or not", async () => {
    const { db, close } = await createTestDatabase(inject("databaseUrl"));
    const job = "0190a0b0-0000-7000-8000-000000000001";
    const queue = { running: async () => null, request: async () => job, find: async () => null };
    const app = (limits: Partial<AppContext>) => testApi(db, { queue, ...limits }).app;
    const allowed = (reportsPerDay: number) => app({ reportsPerDay });
    const today = sql`date_trunc('day', now(), 'UTC')`;
    const yesterday = sql`${today} - interval '1 second'`;
    const token = address(1);
    await db.insert(reports).values([
      { ...reportRow(1, { token }), createdAt: today },
      { ...reportRow(2, { token }), createdAt: yesterday },
      { ...reportRow(3, { token }), createdAt: yesterday },
    ]);
    const failure = { token, quote: "ETH" as const, code: "NO_POOLS", detail: {} };
    await db.insert(reportFailures).values([
      { ...failure, at: today },
      { ...failure, at: yesterday },
    ]);
    const busy = {
      status: 503,
      code: "REPORTS_BUSY",
      message: "Kireal has reached today's report limit. Earlier reports still work.",
    };
    expect(await jobIn(askFor(allowed(3), address(2), "ETH"))).toBe(job);
    expect(await refusal(askFor(allowed(2), address(2), "ETH"))).toEqual(busy);
    expect(await refusal(askFor(allowed(1), address(2), "ETH"))).toEqual(busy);
    await db.insert(reports).values(reportRow(4, { token: address(2) }));
    expect(await hashIn(askFor(allowed(1), address(2), "ETH"))).toBe(hash(4));

    // Large reports, or too many of them since the first day, would fill the database.
    const files = { snapshotGzip: new Uint8Array(7_000), resultGzip: new Uint8Array(500) };
    await db.insert(reports).values([
      { ...reportRow(5, { token, ...files }), createdAt: today },
      { ...reportRow(6, { token, ...files }), createdAt: yesterday },
    ]);
    expect(await jobIn(askFor(app({ bytesPerDay: 7_501 }), address(3), "ETH"))).toBe(job);
    expect(await refusal(askFor(app({ bytesPerDay: 7_500 }), address(3), "ETH"))).toEqual(busy);
    const size = await db.execute<{ bytes: string }>(sql`select pg_database_size(current_database()) as bytes`);
    const bytes = Number(size.rows[0]?.bytes);
    expect(await jobIn(askFor(app({ databaseLimit: bytes * 2 }), address(3), "ETH"))).toBe(job);
    expect(await refusal(askFor(app({ databaseLimit: Math.round(bytes / 2) }), address(3), "ETH"))).toEqual(busy);
    await close();
  });
});

describe("a job", () => {
  const stateOf = (id: string) => read(api(), `/v1/jobs/${id}`, jobSchema);
  const start = () => jobIn(askFor(api(), newToken(), "ETH"));
  const stage = (jobId: string, stage: "reading" | "computing" | "checking", blockNumber: bigint | null) =>
    database.db
      .insert(reportStages)
      .values({ jobId, stage, blockNumber })
      .onConflictDoUpdate({ target: reportStages.jobId, set: { stage, blockNumber } });
  const nothing = { blockNumber: null, hash: null, error: null };

  it("tells how far the report is, and its block once that is known", async () => {
    const id = await start();
    expect(await stateOf(id)).toEqual({ id, state: "queued", ...nothing });
    expect((await take()).id).toBe(id);
    expect(await stateOf(id)).toEqual({ id, state: "reading", ...nothing });
    for (const [name, block] of [
      ["reading", null],
      ["reading", 12_345n],
      ["computing", 12_345n],
      ["checking", 2n ** 60n],
    ] as const) {
      await stage(id, name, block);
      expect(await stateOf(id)).toEqual({ id, state: name, ...nothing, blockNumber: block && String(block) });
    }
    await finish(id, { hash: hash(6) });
    expect(await stateOf(id)).toEqual({ id, state: "done", ...nothing, blockNumber: String(2n ** 60n), hash: hash(6) });
    expect((await send(api(), `/v1/jobs/${id}`)).headers.get("Cache-Control")).toBe("no-store");
  });

  it("waits again if its worker disappeared, and is lost after the third one", async () => {
    const id = await start();
    for (let round = 0; round < 3; round++) {
      expect(await stateOf(id)).toEqual({ id, state: "queued", ...nothing });
      expect((await take()).id).toBe(id);
      await stage(id, "computing", 12_345n);
      expect(await stateOf(id)).toMatchObject({ state: "computing" });
      await boss.fail(REPORT_QUEUE, id, { why: "secret" });
    }
    const response = await send(api(), `/v1/jobs/${id}`);
    const message = `Something went wrong. Reference: ${response.headers.get("X-Request-Id")}`;
    const lost = { ...nothing, state: "failed", error: { code: "INTERNAL", message, v2Pair: null } };
    expect(exactly(jobSchema, await response.json())).toEqual({ id, ...lost, blockNumber: "12345" });
  });

  it("says why there is no report, in the words of the website", async () => {
    // docs/08 section 11, and D-38 for NO_POOLS.
    const texts: Record<ApiCode, string> = {
      BAD_REQUEST: "That request isn't valid.",
      NOT_FOUND: "There's nothing at this address.",
      TOKEN_NOT_FOUND: "There's no token at this address.",
      NOT_ERC20: "There's no token at this address.",
      BAD_DECIMALS: "This token reports an unusual number of decimals, so we can't read it.",
      BAD_SUPPLY: "This token reports an unusual supply, so we can't read it.",
      NO_POOLS: noPools("USDG").message,
      NOTHING_SELLABLE: "Every token is burned, locked or already in the pools.",
      TOO_MANY_TICKS: "This token's pools are too large to read in one go.",
      TOO_MANY_CALLS: "This token has too many pools or locks to read in one go.",
      ENGINES_DISAGREE: "Our two engines didn't agree, so we didn't publish a report. We've been notified.",
      SOURCES_DISAGREE: "Our two data sources didn't match. Try again in a moment.",
      REPORT_TIMEOUT: "The network is slow to answer. Try again in a moment.",
      REPORTS_BUSY: "Kireal has reached today's report limit. Earlier reports still work.",
      REPORT_NOT_FOUND: "This report doesn't exist.",
      LOCK_NOT_FOUND: "This lock doesn't exist.",
      JOB_NOT_FOUND: "This request has expired. Ask for the report again.",
      RATE_LIMITED: "Too many requests. Try again in 30 seconds.",
      UPSTREAM_UNAVAILABLE: "The network is slow to answer. Try again in a moment.",
      INTERNAL: "Something went wrong. Reference: ",
    };
    const detail = { quote: "USDG", seconds: 30, supply: "1", v2Pair: address(9) };
    for (const code of API_CODES) {
      const id = await start();
      await finish((await take()).id, { error: { code, detail } });
      const { state, error } = await stateOf(id);
      expect([state, error?.code]).toEqual(["failed", code]);
      // Only the last text ends with a reference.
      expect(error?.message.replace(/[0-9a-f-]{36}$/, "")).toBe(texts[code]);
    }
  });

  it("names the Uniswap v2 pair of a token that has no other pool", async () => {
    for (const v2Pair of [address(9), null]) {
      const id = await start();
      await finish((await take()).id, { error: { code: "NO_POOLS", detail: { quote: "ETH", v2Pair } } });
      const error = { code: "NO_POOLS", message: noPools("ETH").message, v2Pair };
      expect(await stateOf(id)).toEqual({ id, state: "failed", ...nothing, error });
    }
  });

  it("says if there may be a pool after all, or if there is one that nobody can sell to", async () => {
    const say = async (detail: object) => {
      const id = await start();
      await finish((await take()).id, {
        error: { code: "NO_POOLS", detail: { quote: "USDG", v2Pair: null, ...detail } },
      });
      return (await stateOf(id)).error?.message;
    };
    expect(await say({ refused: 0 })).toBe(noPools("USDG").message);
    expect(await say({ refused: 1 })).toBe(
      "The one pool that buys this token for USDG has a hook that refused every sale we tried.",
    );
    expect(await say({ refused: 12 })).toBe(
      "The 12 pools that buy this token for USDG have hooks that refused every sale we tried.",
    );
    expect(await say({ refused: 0, indexPercent: 40 })).toBe(
      "We found no Uniswap v3 or v4 pool that buys this token for USDG yet. Still indexing Uniswap v4 pools (40%). Some pools may be missing.",
    );
  });

  it("has failed if it was cancelled or ended without a word", async () => {
    const cancelled = await start();
    await boss.cancel(REPORT_QUEUE, cancelled);
    expect(await stateOf(cancelled)).toMatchObject({ state: "failed", hash: null, error: { code: "INTERNAL" } });
    const silent = await start();
    await finish((await take()).id, null);
    expect(await stateOf(silent)).toMatchObject({ state: "failed", hash: null, error: { code: "INTERNAL" } });
  });

  it("has expired once the queue has forgotten it", async () => {
    const gone = {
      status: 404,
      code: "JOB_NOT_FOUND",
      message: "This request has expired. Ask for the report again.",
    };
    const id = await start();
    await boss.deleteJob(REPORT_QUEUE, id);
    expect(await refusal(send(api(), `/v1/jobs/${id}`))).toEqual(gone);
    expect(await refusal(send(api(), "/v1/jobs/0190a0b0-0000-7000-8000-000000000001"))).toEqual(gone);
    for (const wrong of ["1", "latest", id.slice(1), `${id}0`, "%00", "'"]) {
      expect(await refusal(send(api(), `/v1/jobs/${wrong}`)), wrong).toEqual(BAD_REQUEST);
    }
  });
});
