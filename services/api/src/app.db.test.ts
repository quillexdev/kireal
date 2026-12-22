import { createRpc, MAINNET } from "@kireal/chain";
import { settings } from "@kireal/db";
import { createTestDatabase, type TestDatabase } from "@kireal/db/testing";
import type { Log } from "@kireal/service-shared/log";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { createApp } from "./app.ts";
import type { AppContext } from "./context.ts";
import { headReader } from "./head.ts";
import { settingsReader } from "./settings.ts";
import { tokenReader } from "./tokens.ts";

let database: TestDatabase;
beforeAll(async () => {
  database = await createTestDatabase(inject("databaseUrl"));
});
afterAll(() => database.close());

const log = { info() {}, warn() {}, error() {} } as unknown as Log;
const watch = { ready: false };
let healthy = true;
function appFor(env: AppContext["env"]) {
  const client = createRpc(["http://127.0.0.1:1"]);
  const head = headReader(client);
  return createApp({
    env,
    commit: "a".repeat(40),
    publicUrl: "https://api.example",
    webOrigin: "https://web.example",
    secret: "s".repeat(32),
    reportsPerDay: 100,
    client,
    head,
    queue: { request: async () => "", find: async () => null },
    tokens: tokenReader({ db: database.db, client, head, chain: MAINNET }),
    explorer: null,
    chain: MAINNET,
    contracts: { math: "0x01", locks: "0x02", reports: "0x03" },
    explorerUrl: "https://explorer.example",
    db: database.db,
    watch,
    settings: settingsReader(database.db, env, 0),
    ready: async () => ({ database: true, rpc: healthy }),
    log,
  });
}

describe("API", () => {
  it("says what is open, and production starts closed", async () => {
    const config = async (env: AppContext["env"]) => (await appFor(env).request("/v1/config")).json();
    expect(await config("production")).toMatchObject({
      chainId: 4663,
      siteOpen: false,
      locksOpen: false,
      contractsReady: false,
      quotes: [
        { asset: "ETH", decimals: 18 },
        { asset: "USDG", decimals: 6 },
      ],
      sizes: [10, 50, 100, 500, 1000, 2500, 5000, 10000],
    });
    expect(await config("staging")).toMatchObject({ siteOpen: true, locksOpen: false });
    watch.ready = true;
    expect(await config("staging")).toMatchObject({ locksOpen: true, contractsReady: true });
    await database.db.insert(settings).values([{ key: "site_open", value: true }]);
    expect(await config("production")).toMatchObject({ siteOpen: true, locksOpen: false });
  });

  it("answers health checks", async () => {
    const app = appFor("staging");
    expect((await app.request("/healthz")).status).toBe(200);
    expect((await app.request("/readyz")).status).toBe(200);
    healthy = false;
    const response = await app.request("/readyz");
    expect([response.status, await response.json()]).toEqual([
      503,
      { ok: false, checks: { database: true, rpc: false } },
    ]);
    healthy = true;
  });

  it("sends errors in one form, with security headers", async () => {
    const response = await appFor("staging").request("/v1/nothing");
    expect(response.status).toBe(404);
    const body = (await response.json()) as { error: { requestId: string } };
    expect(body).toMatchObject({ error: { code: "NOT_FOUND", message: "There's nothing at this address." } });
    expect(response.headers.get("x-request-id")).toBe(body.error.requestId);
    expect(response.headers.get("content-security-policy")).toBe("default-src 'none'");
  });
});
