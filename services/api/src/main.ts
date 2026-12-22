import { serve } from "@hono/node-server";
import { createRpc, searchExplorer } from "@kireal/chain";
import { chainCursors, connect, waitForSchema } from "@kireal/db";
import { ContractWatch } from "@kireal/service-shared/contracts";
import { chainVars, readChain, variable, volumeVars } from "@kireal/service-shared/env";
import { beat } from "@kireal/service-shared/heartbeat";
import { openQueue } from "@kireal/service-shared/queue";
import { start, waitForChain } from "@kireal/service-shared/start";
import { desc } from "drizzle-orm";
import { z } from "zod";
import { createApp } from "./app.ts";
import { headReader } from "./head.ts";
import { reportQueue } from "./queue.ts";
import { unix } from "./report.ts";
import { settingsReader } from "./settings.ts";
import { tokenReader } from "./tokens.ts";

const vars = {
  ...chainVars,
  ...volumeVars,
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
    // Nobody waits longer than this for an answer.
    timeoutMs: 10_000,
    onError: (err) => log.warn({ err }, "a database connection broke"),
  });
  life.onExit("database", close);
  const client = createRpc(env.RPC_URLS_A);
  const watch = new ContractWatch(client, contracts, log);
  const head = headReader(client, async () => {
    const [cursor] = await db.select().from(chainCursors).orderBy(desc(chainCursors.headBlock)).limit(1);
    // The index follows the chain closely, so it saw this block when it was new.
    return cursor ? { number: cursor.headBlock, time: unix(cursor.updatedAt), at: cursor.updatedAt.getTime() } : null;
  });

  await waitForSchema(pool, { signal });
  const boss = await openQueue(env.DATABASE_URL, { name: "api", log, role: "send" });
  life.onExit("queue", () => boss.stop({ graceful: false }));

  const explorerApi = env.EXPLORER_API_URL;
  const app = createApp({
    env: env.APP_ENV,
    commit: env.APP_COMMIT,
    publicUrl: env.PUBLIC_API_URL,
    webOrigin: env.WEB_ORIGIN,
    secret: env.INTERNAL_HMAC_SECRET,
    reportsPerDay: env.REPORTS_PER_DAY_MAX,
    bytesPerDay: Math.round(env.DATABASE_VOLUME_BYTES * 0.1),
    databaseLimit: Math.round(env.DATABASE_VOLUME_BYTES * 0.9),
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
    needs: {
      database: () => pool.query("select 1").then(() => true),
      rpc: () => client.getChainId().then((id) => id === config.chainId),
    },
    log,
  });
  const server = serve({
    fetch: app.fetch,
    port: env.PORT,
    // Both IPv4 and IPv6: Railway's private network uses IPv6.
    hostname: "::",
    // Railway's proxy keeps idle connections for 60 seconds. If this side closes one first, a request can get lost in it.
    serverOptions: { keepAliveTimeout: 65_000, headersTimeout: 66_000 },
  });
  // Requests that already arrived are still answered.
  life.onExit("server", () => new Promise((done) => server.close(done)));
  log.info({ port: env.PORT }, "listening");
  await Promise.all([
    // The reports in the database can be read while the node is down.
    waitForChain(client, config.chainId, "RPC_URLS_A", { log, signal }),
    watch.watch(signal, 15_000),
    beat(db, "api", () => ({ contractsReady: watch.ready }), log, signal),
  ]);
});
