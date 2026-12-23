import { gunzipSync } from "node:zlib";
import { MAINNET } from "@kireal/chain";
import { settings } from "@kireal/db";
import { createTestDatabase, type TestDatabase } from "@kireal/db/testing";
import { type ErrorCode, KirealError } from "@kireal/engine";
import { VERSION } from "@kireal/service-shared/version";
import { afterAll, afterEach, beforeAll, describe, expect, inject, it, vi } from "vitest";
import type { AppContext } from "./context.ts";
import { statsSchema } from "./schemas.ts";
import { address, askFor, BAD_REQUEST, exactly, refusal, type Sent, send, testApi, WEB } from "./testing.ts";

let database: TestDatabase;
beforeAll(async () => {
  database = await createTestDatabase(inject("databaseUrl"));
});
afterAll(() => database.close());
afterEach(() => database.db.delete(settings));

const queue = {
  running: async () => null,
  request: async () => "0190a0b0-0000-7000-8000-000000000001",
  find: async () => null,
};
const api = (changes: Partial<AppContext> = {}) => testApi(database.db, { queue, ...changes });
/** An API whose first question always fails like this. */
const broken = (error: unknown) => api({ settings: () => Promise.reject(error) });
const NOT_FOUND = { status: 404, code: "NOT_FOUND", message: "There's nothing at this address." };

const config = async (changes: Partial<AppContext>) =>
  (await (await send(api(changes).app, "/v1/config")).json()) as Record<string, unknown>;

describe("the configuration", () => {
  it("says where everything is", async () => {
    const explorerUrl = "https://explorer.example";
    expect(await config({ env: "production", explorerUrl, commit: "c".repeat(40), watch: { ready: true } })).toEqual({
      env: "production",
      chainId: 4663,
      contracts: { math: address(1), locks: address(2), reports: address(3) },
      uniswap: MAINNET.uniswap,
      contractsReady: true,
      siteOpen: false,
      locksOpen: false,
      locksOpenSince: null,
      newLocksPaused: false,
      notice: null,
      quotes: [
        { asset: "ETH", address: address(0), decimals: 18 },
        { asset: "USDG", address: MAINNET.uniswap.usdg, decimals: 6 },
      ],
      sizes: [10, 50, 100, 500, 1_000, 2_500, 5_000, 10_000],
      explorerUrl,
      version: VERSION,
      commit: "c".repeat(40),
    });
    const testnet = { ...MAINNET, chainId: 46_630, uniswap: { ...MAINNET.uniswap, v2Factory: null, usdg: null } };
    expect(await config({ chain: testnet, explorerUrl: null })).toMatchObject({
      env: "staging",
      chainId: 46_630,
      uniswap: { v2Factory: null, usdg: null },
      quotes: [{ asset: "ETH" }],
      explorerUrl: null,
    });
    expect((await send(api().app, "/v1/config")).headers.get("Cache-Control")).toBe("public, max-age=5");
  });

  it("opens production in two steps, and locks only once the contracts exist", async () => {
    const open = async (env: AppContext["env"], ready: boolean) => {
      const { siteOpen, locksOpen, contractsReady } = await config({ env, watch: { ready } });
      expect(contractsReady).toBe(ready);
      return [siteOpen, locksOpen];
    };
    expect([await open("rehearsal", true), await open("staging", true)]).toEqual([
      [true, true],
      [true, true],
    ]);
    expect(await open("staging", false)).toEqual([true, false]);
    expect(await open("production", true)).toEqual([false, false]);
    await database.db.insert(settings).values({ key: "site_open", value: true });
    expect(await open("production", true)).toEqual([true, false]);
    await database.db.insert(settings).values({ key: "locks_open", value: true });
    expect([await open("production", false), await open("production", true)]).toEqual([
      [true, false],
      [true, true],
    ]);
    await database.db.update(settings).set({ value: false });
    expect([await open("production", true), await open("staging", true)]).toEqual([
      [false, false],
      [false, false],
    ]);
  });
});

describe("what the site says when something is wrong", () => {
  it("is a notice on every page, and a pause for new locks that leaves the old ones alone", async () => {
    const said = async () => {
      const { notice, newLocksPaused, locksOpen } = await config({ env: "staging", watch: { ready: true } });
      return { notice, newLocksPaused, locksOpen };
    };
    expect(await said()).toEqual({ notice: null, newLocksPaused: false, locksOpen: true });
    const updatedAt = new Date(1_800_000_000_999);
    await database.db.insert(settings).values([
      { key: "notice", value: "Reports with a v4 pool were too high until today.", updatedAt },
      { key: "new_locks_paused", value: true },
    ]);
    expect(await said()).toEqual({
      notice: { text: "Reports with a v4 pool were too high until today.", since: 1_800_000_000 },
      newLocksPaused: true,
      locksOpen: true,
    });
    await database.db.update(settings).set({ value: false });
    expect(await said()).toEqual({ notice: null, newLocksPaused: false, locksOpen: true });
  });
});

describe("the first weeks of the locks", () => {
  it("are counted from the moment in which production opened them", async () => {
    const since = async (ready = true, env: AppContext["env"] = "production") =>
      (await config({ env, watch: { ready } })).locksOpenSince;
    const updatedAt = new Date(1_800_000_000_999);
    expect(await since()).toBeNull();
    await database.db.insert(settings).values({ key: "locks_open", value: true, updatedAt });
    expect(await since()).toBe(1_800_000_000);
    // Without the contracts there is nothing to open.
    expect(await since(false)).toBeNull();
    await database.db.update(settings).set({ value: false, updatedAt });
    expect(await since()).toBeNull();
    // Nobody wrote anything down for a test network, although its locks are open.
    await database.db.delete(settings);
    expect(await since(true, "staging")).toBeNull();
  });
});

describe("the health checks", () => {
  it("say whether the service runs, and whether it can work", async () => {
    const ready = async (needs: AppContext["needs"]) => {
      const response = await send(api({ needs }).app, "/readyz");
      expect(response.headers.get("Cache-Control")).toBe("no-store");
      return [response.status, await response.json()];
    };
    const { app } = api({ needs: { database: () => Promise.reject(new Error("no database")) } });
    const alive = await send(app, "/healthz");
    expect([alive.status, await alive.json()]).toEqual([200, { ok: true }]);
    const [fine, secret] = [() => true, () => Promise.reject(new Error("secret"))];
    expect(await ready({ database: fine, rpc: fine })).toEqual([
      200,
      { ok: true, checks: { database: true, rpc: true } },
    ]);
    expect(await ready({ database: fine, rpc: secret })).toEqual([
      503,
      { ok: false, checks: { database: true, rpc: false } },
    ]);
  });

  it("don't let Railway restart a service that still has something to show", async () => {
    const start = Date.now();
    vi.useFakeTimers({ toFake: ["Date"], now: start });
    let node = true;
    const { app } = api({ needs: { rpc: () => node } });
    expect((await send(app, "/readyz")).status).toBe(200);
    node = false;
    vi.setSystemTime(start + 60_000);
    const response = await send(app, "/readyz");
    expect([response.status, await response.json()]).toEqual([200, { ok: true, checks: { rpc: false } }]);
    vi.useRealTimers();
  });
});

describe("an error", () => {
  it("has the same form for every address that doesn't exist", async () => {
    const { app } = api();
    for (const path of ["/", "/v1", "/v1/", "/v1/nothing", "/v2/stats", "/v1/stats/more", "/v1/tokens", "/v1/stats/"]) {
      expect(await refusal(send(app, path)), path).toEqual(NOT_FOUND);
    }
    for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
      expect(await refusal(send(app, "/v1/stats", { method })), method).toEqual(NOT_FOUND);
    }
  });

  it("is about the request if the request makes no sense", async () => {
    const { app } = api();
    for (const path of [
      "/v1/reports/%",
      "/v1/reports/%E0%A4%A",
      "/v1/reports/%00",
      "/v1/tokens/%00",
      "/v1/locks/%00",
      "/v1/jobs/%00",
      "/v1/locks?token=%00",
      "/v1/locks?cursor=%00",
      "/v1/reports?cursor=%00",
      "/v1/reports?limit=%00",
      "/v1/tokens/%F0%9F%92%A9/history?quote=ETH",
      "/v1/tokens/%27%3B--",
    ]) {
      expect(await refusal(send(app, path)), path).toEqual(BAD_REQUEST);
    }
  });

  it("that nobody expected leaks nothing, but the log has it under the same reference", async () => {
    const secret = new Error("connect to postgresql://user:hunter2@host/db failed", { cause: { password: "hunter2" } });
    const { app, logged } = broken(secret);
    const response = await send(app, "/v1/config");
    const requestId = response.headers.get("X-Request-Id");
    const everything = `${JSON.stringify([...response.headers])} ${await response.clone().text()}`;
    expect(everything).not.toMatch(/hunter2|postgres|connect|stack|\.ts/);
    const message = `Something went wrong. Reference: ${requestId}`;
    expect(await refusal(response)).toEqual({ status: 500, code: "INTERNAL", message });
    expect(logged.filter(({ level }) => level !== "info")).toEqual([
      { level: "error", fields: { err: secret, requestId }, text: "a request failed" },
    ]);
  });

  it("without a text for visitors is internal too", async () => {
    const engine: ErrorCode = "OVERFLOW";
    for (const error of [new KirealError(engine, { pool: 1 }), "a text", undefined, { code: "NOT_FOUND" }]) {
      const { status, code } = await refusal(send(broken(error).app, "/v1/config"));
      expect([status, code]).toEqual([500, "INTERNAL"]);
    }
    // One that has a text is told as it is, and the log only has it if it isn't the visitor's mistake.
    const known = broken(new KirealError("REPORTS_BUSY"));
    expect(await refusal(send(known.app, "/v1/config"))).toMatchObject({ status: 503, code: "REPORTS_BUSY" });
    expect(known.logged.filter(({ level }) => level === "error")).toHaveLength(1);
    const theirs = broken(new KirealError("TOKEN_NOT_FOUND"));
    expect(await refusal(send(theirs.app, "/v1/config"))).toMatchObject({ status: 404 });
    expect(theirs.logged.filter(({ level }) => level !== "info")).toEqual([]);
  });
});

describe("every answer", () => {
  /** One answer of each kind. */
  async function kinds() {
    const { app } = api();
    const client = { "X-Real-IP": "203.0.113.7" };
    for (let n = 0; n < 120; n++) await send(app, "/v1/stats", { headers: client });
    const preflight = { method: "OPTIONS", headers: { "Access-Control-Request-Method": "GET" } };
    return [
      [200, await send(app, "/v1/stats")],
      [200, await send(app, "/healthz")],
      [202, await askFor(app, address(1), "ETH")],
      [204, await send(app, "/v1/stats", preflight)],
      [204, await send(app, "/v1/stats", { method: "OPTIONS" })],
      [400, await send(app, "/v1/reports?limit=0")],
      [404, await send(app, "/v1/nothing")],
      [404, await send(app, "/")],
      [422, await askFor(app, address(0), "ETH")],
      [429, await send(app, "/v1/stats", { headers: client })],
      [500, await send(broken(new Error()).app, "/v1/config")],
      [503, await send(api({ needs: { rpc: () => false } }).app, "/readyz")],
    ] as const;
  }

  it("has the security headers and a reference of its own", async () => {
    const answers = await kinds();
    expect(answers.map(([, { status }]) => status)).toEqual(answers.map(([status]) => status));
    for (const [status, { headers }] of answers) {
      expect(Object.fromEntries(headers), String(status)).toMatchObject({
        "strict-transport-security": "max-age=63072000; includeSubDomains",
        "x-content-type-options": "nosniff",
        "referrer-policy": "no-referrer",
        "content-security-policy": "default-src 'none'",
        "x-request-id": expect.stringMatching(/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/),
      });
    }
    expect(new Set(answers.map(([, { headers }]) => headers.get("X-Request-Id"))).size).toBe(answers.length);
    // Whoever asks can't choose it.
    const chosen = await send(api().app, "/v1/stats", { headers: { "X-Request-Id": "mine" } });
    expect(chosen.headers.get("X-Request-Id")).not.toBe("mine");
  });

  it("is one line in the log, which says nothing about the visitor", async () => {
    const { app, logged } = api();
    const first = await send(app, "/v1/search?q=secret", { headers: { "X-Real-IP": "203.0.113.7" } });
    const second = await send(app, "/v1/nothing");
    await send(app, "/healthz");
    await send(app, "/readyz");
    const line = (response: Response, path: string) => ({
      level: "info",
      fields: {
        requestId: response.headers.get("X-Request-Id"),
        method: "GET",
        path,
        status: response.status,
        ms: expect.any(Number),
      },
      text: "request",
    });
    expect(logged).toEqual([line(first, "/v1/search"), line(second, "/v1/nothing")]);
  });

  it("is compressed for those who can read that", async () => {
    const { app } = api();
    const plain = await send(app, "/v1/openapi.json");
    const packed = await send(app, "/v1/openapi.json", { headers: { "Accept-Encoding": "br, gzip" } });
    expect([plain, packed].map(({ headers }) => headers.get("Content-Encoding"))).toEqual([null, "gzip"]);
    // Otherwise a cache could give one to somebody who asked for the other.
    expect([plain, packed].map(({ headers }) => headers.get("Vary"))).toEqual(Array(2).fill("Accept-Encoding"));
    const bytes = new Uint8Array(await packed.arrayBuffer());
    const text = await plain.text();
    expect(gunzipSync(bytes).toString()).toBe(text);
    expect(bytes.length).toBeLessThan(text.length / 3);
  });
});

describe("another website", () => {
  const OTHER = "https://other.example";
  const readable = ({ headers }: Response) => headers.get("Access-Control-Allow-Origin") === "*";

  it("may read everything, also what went wrong", async () => {
    const { app } = api();
    const origin = { Origin: OTHER };
    expect(exactly(statsSchema, await (await send(app, "/v1/stats", { headers: origin })).json())).toBeDefined();
    const limited = { ...origin, "X-Real-IP": "203.0.113.7" };
    for (let n = 0; n < 120; n++) await send(app, "/v1/stats", { headers: limited });
    const answers = [
      await send(app, "/v1/stats", { headers: origin }),
      await send(app, "/v1/stats"),
      await send(app, "/v1/reports?limit=0", { headers: origin }),
      await send(app, "/v1/nothing", { headers: origin }),
      await send(app, "/v1/stats", { headers: limited }),
      await send(broken(new Error()).app, "/v1/config", { headers: origin }),
      await askFor(app, address(1), "ETH", { Origin: WEB }),
      await askFor(app, address(1), "BTC", { Origin: WEB }),
    ];
    expect(answers.map(({ status }) => status)).toEqual([200, 200, 400, 404, 429, 500, 202, 400]);
    for (const answer of answers) {
      expect([answer.status, readable(answer)]).toEqual([answer.status, true]);
      expect(answer.headers.get("Access-Control-Expose-Headers")).toBe("X-Request-Id, Retry-After");
      // Nobody is ever signed in, so no browser may send anything that identifies its user.
      expect(answer.headers.has("Access-Control-Allow-Credentials")).toBe(false);
    }
  });

  it("may not ask for reports, but Kireal's own site and programs may", async () => {
    let asked = 0;
    const counting = { ...queue, request: async () => `0190a0b0-0000-7000-8000-00000000000${asked++}` };
    const { app } = api({ queue: counting });
    const statusFor = async (headers: Sent["headers"]) => (await askFor(app, address(1), "ETH", headers)).status;
    expect([await statusFor({}), await statusFor({ Origin: WEB })]).toEqual([202, 202]);
    for (const origin of [OTHER, "null", "", `${WEB}.other.example`, `${WEB}:8443`, "http://web.example", `${WEB}/`]) {
      expect(await refusal(askFor(app, address(1), "ETH", { Origin: origin })), origin).toEqual(BAD_REQUEST);
      // A browser sends a form without asking first.
      const form = { Origin: origin, "Content-Type": "text/plain" };
      expect(await refusal(askFor(app, address(1), "ETH", form)), origin).toEqual(BAD_REQUEST);
    }
    expect(asked).toBe(2);
  });

  it("learns that from the browser's question beforehand", async () => {
    const { app } = api();
    const allowed = async (origin: string, wanted: string, path = `/v1/tokens/${address(1)}/reports`) => {
      const headers = { Origin: origin, "Access-Control-Request-Method": wanted };
      const response = await send(app, path, { method: "OPTIONS", headers });
      expect([response.status, await response.text()]).toEqual([204, ""]);
      return Object.fromEntries([...response.headers].filter(([name]) => name.startsWith("access-control-")));
    };
    const yes = (method: string) => ({
      "access-control-allow-origin": "*",
      "access-control-allow-methods": method,
      "access-control-allow-headers": "Content-Type",
      "access-control-max-age": "86400",
    });
    expect(await allowed(WEB, "POST")).toEqual(yes("POST"));
    expect(await allowed(WEB, "GET")).toEqual(yes("GET"));
    expect(await allowed(OTHER, "GET", "/v1/stats")).toEqual(yes("GET"));
    for (const [origin, method] of [
      [OTHER, "POST"],
      ["null", "POST"],
      [WEB, "DELETE"],
      [OTHER, "PUT"],
    ] as const) {
      expect(await allowed(origin, method), `${method} from ${origin}`).toEqual({});
    }
  });
});
