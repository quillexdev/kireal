import { serve } from "@hono/node-server";
import { createRpc, searchExplorer } from "@kireal/chain";
import { connect, waitForSchema } from "@kireal/db";
import { ContractWatch } from "@kireal/service-shared/contracts";
import { chainVars, readChain, variable } from "@kireal/service-shared/env";
import { beat } from "@kireal/service-shared/heartbeat";
import { openQueue } from "@kireal/service-shared/queue";
import { assertChain, start } from "@kireal/service-shared/start";
import { z } from "zod";
import { createApp } from "./app.ts";
import { headReader } from "./head.ts";
import { reportQueue } from "./queue.ts";
import { settingsReader } from "./settings.ts";
import { tokenReader } from "./tokens.ts";

const vars = {
  ...chainVars,
  PUBLIC_API_URL: variable.url,
  WEB_ORIGIN: variable.url,
  INTERNAL_HMAC_SECRET: z.string().min(32),
  REPORTS_PER_DAY_MAX: z.coerce.number().int().positive().default(20_000),
  EXPLORER_URL: variable.url.optional(),
  EXPLORER_API_URL: variable.url.optional(),
};

await start("api", vars, async ({ env, log, life }) => {
  const { config, contracts } = readChain(env);
  const { signal } = life;
  const { db, pool, close } = connect(env.DATABASE_URL, {
    name: "api",
    max: 15,
    onError: (err) => log.warn({ err }, "a database connection broke"),
  });
  life.onExit("database", close);
  const client = createRpc(env.RPC_URLS_A);
  const watch = new ContractWatch(client, contracts, log);
  const head = headReader(client);

  await assertChain(client, config.chainId, "RPC_URLS_A");
  await waitForSchema(pool, { signal, timeoutMs: 60_000 });
  const boss = await openQueue(env.DATABASE_URL, { name: "api", log, role: "send" });
  life.onExit("queue", () => boss.stop({ graceful: false }));
  await Promise.all([watch.check(), head()]);

  const explorerApi = env.EXPLORER_API_URL;
  const app = createApp({
    env: env.APP_ENV,
    commit: env.APP_COMMIT,
    publicUrl: env.PUBLIC_API_URL,
    webOrigin: env.WEB_ORIGIN,
    secret: env.INTERNAL_HMAC_SECRET,
    reportsPerDay: env.REPORTS_PER_DAY_MAX,
    chain: config,
    contracts,
    explorerUrl: env.EXPLORER_URL ?? null,
    db,
    client,
    head,
    queue: reportQueue(boss),
    tokens: tokenReader({ db, client, head, chain: config }),
    explorer: explorerApi === undefined ? null : (text) => searchExplorer(explorerApi, text),
    watch,
    settings: settingsReader(db, env.APP_ENV),
    ready: async () => ({
      database: await pool.query("select 1").then(() => true),
      rpc: await client.getChainId().then((id) => id === config.chainId),
    }),
    log,
  });
  // Both IPv4 and IPv6: Railway's private network uses IPv6.
  const server = serve({ fetch: app.fetch, port: env.PORT, hostname: "::" });
  // Requests that already arrived are still answered.
  life.onExit("server", () => new Promise((done) => server.close(done)));
  log.info({ port: env.PORT }, "listening");
  await Promise.all([watch.watch(signal), beat(db, "api", () => ({ contractsReady: watch.ready }), log, signal)]);
});
