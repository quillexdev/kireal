import { serve } from "@hono/node-server";
import { createRpc } from "@kireal/chain";
import { connect, waitForSchema } from "@kireal/db";
import { ContractWatch } from "@kireal/service-shared/contracts";
import { chainVars, readChain, variable } from "@kireal/service-shared/env";
import { beat } from "@kireal/service-shared/heartbeat";
import { assertChain, start } from "@kireal/service-shared/start";
import { createApp } from "./app.ts";
import { settingsReader } from "./settings.ts";

const vars = { ...chainVars, EXPLORER_URL: variable.url.optional() };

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

  let started = false;
  const app = createApp({
    env: env.APP_ENV,
    commit: env.APP_COMMIT,
    chain: config,
    contracts,
    explorerUrl: env.EXPLORER_URL ?? null,
    db,
    watch,
    settings: settingsReader(db, env.APP_ENV),
    ready: async () => ({
      database: await pool.query("select 1").then(() => true),
      rpc: await client.getChainId().then((id) => id === config.chainId),
      started,
    }),
    log,
  });
  // Both IPv4 and IPv6: Railway's private network uses IPv6.
  const server = serve({ fetch: app.fetch, port: env.PORT, hostname: "::" });
  // Requests that already arrived are still answered.
  life.onExit("server", () => new Promise((done) => server.close(done)));

  await assertChain(client, config.chainId, "RPC_URLS_A");
  await waitForSchema(pool, { signal, timeoutMs: 60_000 });
  await watch.check();
  started = true;
  log.info({ port: env.PORT }, "listening");
  await Promise.all([
    watch.watch(signal),
    beat(db, "api", () => ({ contractsReady: watch.ready }), log, signal),
  ]);
});
