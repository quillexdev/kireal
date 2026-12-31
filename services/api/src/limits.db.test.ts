import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { serve } from "@hono/node-server";
import { reports } from "@kireal/db";
import { createTestDatabase, type TestDatabase } from "@kireal/db/testing";
import { SIGNATURE_HEADER, sign } from "@kireal/service-shared/signature";
import { sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, describe, expect, inject, it, vi } from "vitest";
import { statsSchema } from "./schemas.ts";
import {
  type App,
  address,
  askFor,
  BAD_REQUEST,
  exactly,
  refusal,
  reportRow,
  SECRET,
  send,
  signed,
  testApi,
} from "./testing.ts";

let database: TestDatabase;
beforeAll(async () => {
  database = await createTestDatabase(inject("databaseUrl"));
});
afterAll(() => database.close());
afterEach(() => vi.useRealTimers());

const JOB = "0190a0b0-0000-7000-8000-000000000001";
const queue = { running: async () => null, request: async () => JOB, find: async () => null };
const newApp = () => testApi(database.db, { queue }).app;
const from = (client: string, more: Readonly<Record<string, string>> = {}) => ({
  headers: { "X-Real-IP": client, ...more },
});
const ask = async (app: App, client: string, path = "/v1/stats") => (await send(app, path, from(client))).status;
const times = async <T>(count: number, work: (n: number) => Promise<T>) => {
  const answers: T[] = [];
  for (let n = 1; n <= count; n++) answers.push(await work(n));
  return answers;
};

describe("the limit of 120 requests a minute", () => {
  it("counts everything that a client asks for, and says how long to wait", async () => {
    const app = newApp();
    const client = "203.0.113.7";
    const paths = ["/v1/stats", "/v1/locks/7", "/v1/nothing", "/v1/reports?limit=0", "/v1/openapi.json"];
    const answers = await times(119, (n) => ask(app, client, paths[n % paths.length]));
    expect(new Set(answers)).toEqual(new Set([200, 404, 400]));
    expect((await askFor(app, address(1), "ETH", { "X-Real-IP": client })).status).toBe(202);
    const response = await send(app, "/v1/stats", from(client));
    const wait = response.headers.get("Retry-After");
    expect(Number(wait)).toBeGreaterThan(50);
    expect(Number(wait)).toBeLessThanOrEqual(60);
    const message = `Too many requests. Try again in ${wait} seconds.`;
    expect(await refusal(response)).toEqual({ status: 429, code: "RATE_LIMITED", message });
    for (const path of paths) expect(await ask(app, client, path)).toBe(429);
    expect((await askFor(app, address(1), "ETH", { "X-Real-IP": client })).status).toBe(429);
    // Others don't notice, and neither do the checks of whoever runs this service.
    expect(await ask(app, "203.0.113.8")).toBe(200);
    expect([await ask(app, client, "/healthz"), await ask(app, client, "/readyz")]).toEqual([200, 200]);
  });

  it("starts again after a minute", async () => {
    const start = Date.now();
    vi.useFakeTimers({ toFake: ["Date"], now: start });
    const app = newApp();
    const client = "203.0.113.7";
    expect(new Set(await times(120, () => ask(app, client)))).toEqual(new Set([200]));
    vi.setSystemTime(start + 59_999);
    const late = await send(app, "/v1/stats", from(client));
    expect([late.status, late.headers.get("Retry-After")]).toEqual([429, "1"]);
    vi.setSystemTime(start + 60_000);
    expect(new Set(await times(120, () => ask(app, client)))).toEqual(new Set([200]));
    expect(await ask(app, client)).toBe(429);
  });

  it("is for a whole IPv6 network", async () => {
    const app = newApp();
    await times(120, (n) => ask(app, `2001:db8:1:2::${n.toString(16)}`));
    expect(await ask(app, "2001:DB8:1:2:ffff:ffff:ffff:ffff")).toBe(429);
    expect(await ask(app, "2001:db8:1:3::1")).toBe(200);
  });

  it("knows a client by its connection if no proxy names it", async () => {
    const server = serve({ fetch: newApp().fetch, port: 0, hostname: "::" });
    if (!server.listening) await once(server, "listening");
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1/stats`;
    const get = async (sent = {}) => {
      const response = await fetch(url, sent);
      await response.text();
      return response.status;
    };
    expect(await times(121, () => get())).toEqual([...Array(120).fill(200), 429]);
    expect(await get(from("203.0.113.7"))).toBe(200);
    const closed = once(server, "close");
    server.close();
    await closed;
  });
});

describe("the limit of 6 new reports a minute", () => {
  const post = (app: App, client: string, token: number) => askFor(app, address(token), "ETH", { "X-Real-IP": client });

  it("doesn't count reports that are already there", async () => {
    const app = newApp();
    const client = "203.0.113.7";
    await database.db.insert(reports).values(reportRow(1, { token: address(100) }));
    const existing = () => post(app, client, 100);
    const answers = [
      ...(await times(10, existing)),
      ...(await times(6, (n) => post(app, client, n))),
      ...(await times(2, (n) => post(app, client, n))),
      ...(await times(3, existing)),
    ].map(({ status }) => status);
    expect(answers).toEqual([...Array(10).fill(200), ...Array(6).fill(202), 429, 429, 200, 200, 200]);
    // The same report as a new one, once it's older than 30 seconds.
    await database.db.update(reports).set({ createdAt: sql`now() - interval '31 seconds'` });
    const refused = await existing();
    expect(Number(refused.headers.get("Retry-After"))).toBeGreaterThan(50);
    expect(await refusal(refused)).toMatchObject({ status: 429, code: "RATE_LIMITED" });
    // Reading isn't affected, and neither are other clients.
    expect(await ask(app, client)).toBe(200);
    expect((await post(app, "203.0.113.8", 1)).status).toBe(202);
  });

  it("doesn't count requests for a report that is being made already", async () => {
    const running = async ({ token }: { readonly token: string }) => (token === address(50) ? JOB : null);
    const { app } = testApi(database.db, { queue: { ...queue, running } });
    const client = "203.0.113.7";
    const same = () => post(app, client, 50);
    const answers = [
      ...(await times(8, same)),
      ...(await times(6, (n) => post(app, client, n))),
      await post(app, client, 7),
      await same(),
    ].map(({ status }) => status);
    expect(answers).toEqual([...Array(14).fill(202), 429, 202]);
  });

  it("doesn't count requests on a day that is full", async () => {
    const { app } = testApi(database.db, { queue, reportsPerDay: 0 });
    const answers = await times(8, (n) => post(app, "203.0.113.7", n));
    expect(answers.map(({ status }) => status)).toEqual(Array(8).fill(503));
  });

  it("is for a whole IPv6 network", async () => {
    const app = newApp();
    await times(6, (n) => post(app, `2001:db8:1:2::${n}`, n));
    expect((await post(app, "2001:db8:1:2:a:b:c:d", 1)).status).toBe(429);
    expect((await post(app, "2001:db8:1:3::", 1)).status).toBe(202);
  });

  it("isn't used up by requests that aren't valid", async () => {
    const app = newApp();
    const client = "203.0.113.7";
    const wrong = await times(8, () => askFor(app, address(1), "BTC", { "X-Real-IP": client }));
    expect(await refusal(wrong[7] as Response)).toEqual(BAD_REQUEST);
    expect((await times(6, (n) => post(app, client, n))).map(({ status }) => status)).toEqual(Array(6).fill(202));
  });
});

describe("a signature", () => {
  const client = "203.0.113.7";
  const path = "/v1/stats";
  /** An app whose limits this client has already used up. */
  async function usedUp() {
    const app = newApp();
    await times(6, (n) => askFor(app, address(n), "ETH", { "X-Real-IP": client }));
    await times(114, () => ask(app, client));
    expect(await ask(app, client)).toBe(429);
    return app;
  }

  it("takes away the limits", async () => {
    const app = await usedUp();
    const answers = await times(130, () => send(app, path, from(client, signed("GET", path))));
    expect(new Set(answers.map(({ status }) => status))).toEqual(new Set([200]));
    expect(exactly(statsSchema, await answers[0]?.json())).toEqual({ reports: 1, tokens: 1, activeLocks: 0 });
    const reports = `/v1/tokens/${address(1)}/reports`;
    const headers = { "X-Real-IP": client, ...signed("POST", reports) };
    const jobs = await times(8, () => askFor(app, address(1), "ETH", headers));
    expect(jobs.map(({ status }) => status)).toEqual(Array(8).fill(202));
    // It was only valid for those requests.
    expect(await ask(app, client)).toBe(429);
  });

  it("doesn't help if it's old, made up, or for another request", async () => {
    const app = await usedUp();
    const now = Date.now();
    const good = sign(SECRET, "GET", path);
    const [time = "", mac = ""] = good.split(".");
    const wrong = {
      "a minute old": sign(SECRET, "GET", path, now - 61_000),
      "from the future": sign(SECRET, "GET", path, now + 62_000),
      "for another path": sign(SECRET, "GET", "/v1/status"),
      "for another method": sign(SECRET, "POST", path),
      "made with another secret": sign("t".repeat(32), "GET", path),
      "with another time": `${Number(time) + 1}.${mac}`,
      "cut off": good.slice(0, -1),
      "without a time": mac,
      "in capital letters": `${time}.${mac.toUpperCase()}`,
      empty: "",
    };
    for (const [name, signature] of Object.entries(wrong)) {
      const response = await send(app, path, from(client, { [SIGNATURE_HEADER]: signature }));
      expect(response.status, name).toBe(429);
    }
    expect((await send(app, path, from(client, { [SIGNATURE_HEADER]: good }))).status).toBe(200);
    // What the first one opens stays closed for a request that only looks like it.
    expect((await send(app, "/v1/stats/", from(client, { [SIGNATURE_HEADER]: good }))).status).toBe(429);
  });
});
