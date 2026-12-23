import { readFileSync } from "node:fs";
import { type FakeChain, nodeError } from "@kireal/chain/testing";
import { chainCursors, connect, heartbeats, locks, opsRuns, reportFailures, reports, settings } from "@kireal/db";
import { createTestDatabase, type TestDatabase } from "@kireal/db/testing";
import { API_CODES } from "@kireal/engine";
import type { Launch } from "@kireal/service-shared/launch";
import type { StoredLeg } from "@kireal/service-shared/report";
import { sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, inject, it } from "vitest";
import type { AppContext } from "./context.ts";
import { type Status, statsSchema, statusSchema } from "./schemas.ts";
import {
  type App,
  address,
  hash,
  lockRow,
  META,
  read,
  refusal,
  reportRow,
  send,
  signed,
  TOKEN,
  testApi,
} from "./testing.ts";

let database: TestDatabase;
beforeAll(async () => {
  database = await createTestDatabase(inject("databaseUrl"));
});
afterAll(() => database.close());
afterEach(async () => {
  const tables = [chainCursors, heartbeats, locks, opsRuns, reportFailures, reports, settings];
  for (const table of tables) await database.db.delete(table);
});

const secondsNow = () => Math.floor(Date.now() / 1000);
const ago = (seconds: number) => sql`now() - make_interval(secs => ${seconds})`;
/** Blocks come every 100 ms. */
const PER_SECOND = 10;
const HEAD = 40_000_000n;

describe("the status", () => {
  /** An API next to a node whose newest block is this many seconds old. */
  function api(changes: Partial<AppContext> = {}, age = 0) {
    const made = testApi(database.db, changes);
    const { chain } = made;
    chain.block = HEAD;
    const born = secondsNow() - age;
    // The time of the block that was asked for last.
    const timestamp = () => BigInt(born) - (HEAD - (chain.requests.at(-1)?.block ?? HEAD)) / BigInt(PER_SECOND);
    Object.defineProperty(chain, "timestamp", { get: timestamp });
    return made;
  }
  const status = (app: App) => read(app, "/v1/status", statusSchema);
  const now = async (changes: Partial<AppContext> = {}) => status(api(changes).app);
  const statesOf = ({ overall, services }: Status) => [overall, ...services.map(({ state }) => state)];

  const beat = (service: string, seconds: number) =>
    database.db
      .insert(heartbeats)
      .values({ service, version: `1.0.${service.length}`, detail: {}, at: ago(seconds) })
      .onConflictDoUpdate({ target: heartbeats.service, set: { at: ago(seconds) } });
  /** Where an index is: this many seconds behind the chain, and written this many seconds ago. */
  const cursor = (stream: string, behind: number, written = 0, first = 0n) => {
    const row = { firstBlock: first, nextBlock: first, headBlock: HEAD - BigInt(Math.round(behind * PER_SECOND)) };
    return database.db
      .insert(chainCursors)
      .values({ stream, ...row, updatedAt: ago(written) })
      .onConflictDoUpdate({ target: chainCursors.stream, set: { ...row, updatedAt: ago(written) } });
  };
  /** The same for all of them, as the indexer writes them. */
  const cursors = (behind: number) =>
    Promise.all(["v4-pools", "locks", "reports"].map((stream) => cursor(stream, behind)));
  beforeEach(async () => {
    await Promise.all([beat("api", 1), beat("indexer", 20), beat("reporter", 40), cursors(1)]);
  });

  it("is fine when all services are", async () => {
    const { app } = api();
    const shown = await status(app);
    expect(shown).toEqual({
      overall: "operational",
      chainId: 4663,
      latestBlock: String(HEAD),
      services: [
        { name: "api", state: "ok", lastSeen: expect.any(Number), version: "1.0.3" },
        { name: "indexer", state: "ok", lastSeen: expect.any(Number), version: "1.0.7" },
        { name: "reporter", state: "ok", lastSeen: expect.any(Number), version: "1.0.8" },
      ],
      v4IndexPercent: 100,
      engine: JSON.parse(readFileSync(new URL("../../../engine/verdict.json", import.meta.url), "utf8")),
      last24h: { reports: 0, medianSeconds: null, checksMatched: 0, checksRun: 0, failed: 0 },
      recompute: { matched: 0, run: 0 },
    });
    const ages = shown.services.map(({ lastSeen }) => secondsNow() - (lastSeen ?? 0));
    for (const [i, age] of [1, 20, 40].entries()) expect(Math.abs((ages[i] ?? 0) - age)).toBeLessThanOrEqual(5);
    expect((await send(app, "/v1/status")).headers.get("Cache-Control")).toBe("public, max-age=10");
  });

  it("follows the last sign of life of each service", async () => {
    for (const [i, service] of ["api", "indexer", "reporter"].entries()) {
      const states = (state: string) => ["ok", "ok", "ok"].with(i, state);
      await beat(service, 3 * 60 - 5);
      expect(statesOf(await now())).toEqual(["operational", "ok", "ok", "ok"]);
      await beat(service, 3 * 60 + 5);
      expect(statesOf(await now())).toEqual(["delayed", ...states("delayed")]);
      await beat(service, 15 * 60 - 5);
      expect(statesOf(await now())).toEqual(["delayed", ...states("delayed")]);
      await beat(service, 15 * 60 + 5);
      expect(statesOf(await now())).toEqual(["down", ...states("down")]);
      await beat(service, 1);
    }
    // One that never said anything.
    await database.db.delete(heartbeats).where(sql`service = 'reporter'`);
    const silent = await now();
    expect(statesOf(silent)).toEqual(["down", "ok", "ok", "down"]);
    expect(silent.services[2]).toEqual({ name: "reporter", state: "down", lastSeen: null, version: null });
  });

  it("notices an index that is behind the chain, or that nobody writes any more", async () => {
    const state = async (changes: Partial<AppContext> = {}) => (await now(changes)).services[1]?.state;
    await cursor("v4-pools", 115);
    expect(await state()).toBe("ok");
    await cursor("v4-pools", 125);
    expect(await state()).toBe("delayed");
    await cursor("v4-pools", 0, 125);
    expect(await state()).toBe("delayed");
    await cursor("v4-pools", 0, 100);
    expect(await state()).toBe("ok");
    // The index of the locks only matters once their contract exists.
    const beforeAndAfter = async () => [
      await state({ watch: { ready: false } }),
      await state({ watch: { ready: true } }),
    ];
    await cursor("locks", 500);
    expect(await beforeAndAfter()).toEqual(["ok", "delayed"]);
    // Then it's also missed if nobody has ever written it.
    await database.db.delete(chainCursors).where(sql`stream = 'locks'`);
    expect(await beforeAndAfter()).toEqual(["ok", "delayed"]);
    await database.db.delete(chainCursors);
    expect(await beforeAndAfter()).toEqual(["delayed", "delayed"]);
  });

  it("notices a node that is behind the chain itself, although the index has nearly all of its blocks", async () => {
    const states = async (age: number) => statesOf(await status(api({}, age).app));
    expect(await states(110)).toEqual(["operational", "ok", "ok", "ok"]);
    expect(await states(125)).toEqual(["delayed", "ok", "delayed", "ok"]);
  });

  it("isn't disturbed by an index that already has a newer block than the API's node", async () => {
    await cursors(-2);
    const { app, logged } = api();
    expect(statesOf(await status(app))).toEqual(["operational", "ok", "ok", "ok"]);
    expect(logged.filter(({ level }) => level === "warn")).toEqual([]);
  });

  it("says that the API is slow when its node doesn't answer, and still shows the rest", async () => {
    const { app, chain, logged } = api({
      head: async () => ({ number: HEAD, time: secondsNow(), fresh: false }),
    });
    chain.before = () => {
      throw nodeError(429, "Too Many Requests");
    };
    expect(statesOf(await status(app))).toEqual(["delayed", "delayed", "ok", "ok"]);
    expect(chain.requests).toEqual([]);
    expect(logged.filter(({ level }) => level === "warn")).toEqual([]);

    // The node gives the newest block, but not the one of the index.
    const half = api();
    half.chain.before = trouble(half.chain);
    expect(statesOf(await status(half.app))).toEqual(["delayed", "ok", "delayed", "ok"]);
    expect(half.logged.filter(({ level }) => level === "warn")).toHaveLength(1);
  });
  const trouble = (chain: FakeChain) => () => {
    if (chain.requests.length > 1) throw nodeError(-32_000, "header not found");
  };

  it("tells how much of the chain has been searched for v4 pools", async () => {
    const percent = async () => (await now()).v4IndexPercent;
    const behind = (blocks: bigint) => Number(blocks) / PER_SECOND;
    const first = 10_000_000n;
    await cursor("v4-pools", behind(HEAD - first), 0, first);
    expect(await percent()).toBe(0);
    await cursor("v4-pools", behind((HEAD - first) / 4n), 0, first);
    expect(await percent()).toBe(75);
    // Until it's done it never says so.
    await cursor("v4-pools", behind(1_201n), 0, first);
    expect(await percent()).toBe(99);
    await cursor("v4-pools", behind(1_200n), 0, first);
    expect(await percent()).toBe(100);
    await database.db.delete(chainCursors);
    expect(await percent()).toBe(0);
  });

  it("sums up the last 24 hours", async () => {
    const DAY = 86_400;
    const leg = (result: StoredLeg["result"]): StoredLeg => ({ bps: 10, pool: 0, result, quoted: null, reason: null });
    const report = (n: number, total: number, seconds: number, ...results: StoredLeg["result"][]) => ({
      ...reportRow(n, { meta: { ms: { ...META.ms, total } }, checks: results.map(leg) }),
      createdAt: ago(seconds),
    });
    await database.db
      .insert(reports)
      .values([
        report(1, 2_000, 60, "match", "match", "unavailable"),
        report(2, 9_100, DAY - 60, "match", "differs"),
        report(3, 90_000, DAY + 60, "match", "differs"),
      ]);
    const failure = { token: TOKEN, quote: "ETH" as const, detail: {} };
    // Of these, six are Kireal's own fault. The others are facts about tokens.
    await database.db
      .insert(reportFailures)
      .values([
        ...API_CODES.map((code) => ({ ...failure, code, at: ago(60) })),
        { ...failure, code: "INTERNAL", at: ago(DAY + 60) },
      ]);
    const totals = { reports: 2, checksMatched: 3, checksRun: 4, failed: 6 };
    // Between 2 and 9.1 seconds.
    expect((await now()).last24h).toEqual({ ...totals, medianSeconds: 5.6 });
    await database.db.insert(reports).values(report(4, 2_340, 5));
    expect((await now()).last24h).toEqual({ ...totals, reports: 3, medianSeconds: 2.3 });
  });

  it("sums up the reports that were computed again in the last 30 days", async () => {
    const DAY = 86_400;
    const run = (matched: number, days: number | null, command = "recompute-audit") => ({
      command,
      commit: "c",
      summary: { matched, run: matched + 1 },
      finishedAt: days === null ? null : ago(days * DAY),
    });
    await database.db.insert(opsRuns).values([
      run(50, 0),
      run(20, 29),
      run(300, 31),
      run(4_000, 1, "backup"),
      // This one is still running.
      run(50_000, null),
    ]);
    expect((await now()).recompute).toEqual({ matched: 70, run: 72 });
  });

  it("says that everything is down when the database is, and still shows what comes from elsewhere", async () => {
    const gone = connect("postgresql://nobody@127.0.0.1:1/none", { name: "test" });
    const { app, chain, logged } = testApi(gone.db, {});
    const down = (name: string) => ({ name, state: "down", lastSeen: null, version: null });
    const wanted = {
      overall: "down",
      chainId: 4663,
      latestBlock: String(chain.block),
      services: [down("api"), down("indexer"), down("reporter")],
      v4IndexPercent: null,
      engine: expect.objectContaining({ level: "rust" }),
      last24h: null,
      recompute: null,
    };
    expect(await status(app)).toEqual(wanted);
    expect(logged.filter(({ level }) => level === "error")).toHaveLength(1);
    // Not even the node is there.
    const alone = testApi(gone.db, {});
    alone.chain.before = () => {
      throw nodeError(429, "Too Many Requests");
    };
    expect(await status(alone.app)).toEqual({ ...wanted, latestBlock: null });
    await gone.close();
  });

  it("is worked out once for everybody who asks at the same time", async () => {
    const { app, chain } = api();
    const answers = await Promise.all(Array.from({ length: 50 }, () => status(app)));
    expect(new Set(answers.map((answer) => JSON.stringify(answer))).size).toBe(1);
    expect(chain.requests).toHaveLength(2);
    await beat("reporter", 3_600);
    expect(await status(app)).toEqual(answers[0]);
    expect((await now()).overall).toBe("down");
  });
});

describe("the launch", () => {
  const launch: Launch = {
    commit: "a".repeat(40),
    testnet: {
      state: "running",
      address: address(0xabc),
      requiredWei: "20000000000000000",
      balanceWei: "0",
      steps: [
        { id: "T1", state: "done", tx: hash(1), note: null, at: 1_800_000_000 },
        { id: "T2", state: "pending", tx: null, note: "Waits for T1", at: null },
      ],
    },
    gate: { passed: false, checkedAt: null, items: [{ id: "G1", label: "Suites", passed: false, detail: "0 of 3" }] },
    mainnet: { state: "locked", address: null, requiredWei: null, steps: [] },
  };
  const NOT_FOUND = { status: 404, code: "NOT_FOUND", message: "There's nothing at this address." };
  const app = (env: AppContext["env"]) => testApi(database.db, { env }).app;
  const store = (value: unknown) => database.db.insert(settings).values({ key: "launch", value });

  it("is public on test networks, and doesn't exist in production", async () => {
    for (const env of ["rehearsal", "staging"] as const) {
      expect(await refusal(send(app(env), "/v1/launch"))).toEqual(NOT_FOUND);
    }
    await store(launch);
    for (const env of ["rehearsal", "staging"] as const) {
      const response = await send(app(env), "/v1/launch");
      expect(response.headers.get("Cache-Control")).toBe("public, max-age=5");
      expect([response.status, await response.json()]).toEqual([200, launch]);
    }
    expect(await refusal(send(app("production"), "/v1/launch"))).toEqual(NOT_FOUND);
    const headers = signed("GET", "/v1/launch");
    expect(await refusal(send(app("production"), "/v1/launch", { headers }))).toEqual(NOT_FOUND);
  });

  it("is told to Kireal's own services everywhere, and to nobody else", async () => {
    const path = "/v1/internal/launch";
    const headers = signed("GET", path);
    for (const env of ["rehearsal", "staging", "production"] as const) {
      expect(await refusal(send(app(env), path, { headers }))).toEqual(NOT_FOUND);
    }
    await store(launch);
    for (const env of ["rehearsal", "staging", "production"] as const) {
      const response = await send(app(env), path, { headers });
      expect(response.headers.get("Cache-Control")).toBe("no-store");
      expect([response.status, await response.json()]).toEqual([200, launch]);
      expect(await refusal(send(app(env), path))).toEqual(NOT_FOUND);
      const old = signed("GET", path, Date.now() - 61_000);
      for (const wrong of [old, signed("GET", "/v1/launch"), signed("POST", path)]) {
        expect(await refusal(send(app(env), path, { headers: wrong }))).toEqual(NOT_FOUND);
      }
    }
  });
});

describe("the numbers on the home page", () => {
  it("count reports, their tokens, and locks that still hold something", async () => {
    const { app } = testApi(database.db);
    const stats = (from = app) => read(from, "/v1/stats", statsSchema);
    const empty = { reports: 0, tokens: 0, activeLocks: 0 };
    expect(await stats()).toEqual(empty);
    await database.db
      .insert(reports)
      .values([reportRow(1), reportRow(2), reportRow(3, { quote: "USDG" }), reportRow(4, { token: address(1) })]);
    await database.db
      .insert(locks)
      .values([lockRow(1), lockRow(2, { released: 999n }), lockRow(3, { released: 1_000n })]);
    // Everybody gets the same answer for ten seconds.
    expect(await stats()).toEqual(empty);
    expect(await stats(testApi(database.db).app)).toEqual({ reports: 4, tokens: 2, activeLocks: 2 });
    expect((await send(app, "/v1/stats")).headers.get("Cache-Control")).toBe("public, max-age=10");
  });
});
