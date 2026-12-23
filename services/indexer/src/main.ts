import { createRpc, LogReader } from "@kireal/chain";
import { connect, holdLock, LOCKS, waitForSchema } from "@kireal/db";
import { Alarms } from "@kireal/service-shared/alarms";
import { chainVars, readChain, variable, volumeVars } from "@kireal/service-shared/env";
import { serveHealth } from "@kireal/service-shared/health";
import { beat } from "@kireal/service-shared/heartbeat";
import { sleep } from "@kireal/service-shared/shutdown";
import { start, waitForChain } from "@kireal/service-shared/start";
import { watchFeeTiers } from "./jobs/fee-tiers.ts";
import { followLockTokens } from "./jobs/lock-tokens.ts";
import { pruneDaily } from "./jobs/prune.ts";
import { follow, type StreamState } from "./stream.ts";
import { allStreams } from "./streams.ts";

const vars = { ...chainVars, ...volumeVars, ALERT_WEBHOOK_URL: variable.url.optional() };

await start("indexer", vars, async ({ env, log, life }) => {
  const { config, contracts } = readChain(env);
  const { signal } = life;
  const { db, pool, close } = connect(env.DATABASE_URL, {
    name: "indexer",
    max: 6,
    onError: (err) => log.warn({ err }, "a database connection broke"),
  });
  life.onExit("database", close);

  const client = createRpc(env.RPC_URLS_A);
  const states = new Map<string, StreamState>();
  let started = false;
  const health = await serveHealth(env.PORT, {
    database: () => pool.query("select 1").then(() => true),
    rpc: () => client.getChainId().then((id) => id === config.chainId),
    started: () => started,
  });
  life.onExit("health", () => health.close());

  await waitForChain(client, config.chainId, "RPC_URLS_A", { log, signal });
  await waitForSchema(pool, { signal });
  // Ready from here on. During a deployment the old instance still holds the lock, and it only stops once this one is
  // ready.
  started = true;
  const lock = await holdLock(env.DATABASE_URL, LOCKS.indexer, {
    signal,
    onLost: (error) => void life.stop("the indexer's lock was lost", error),
  });
  life.onExit("lock", lock.release);
  log.info("indexing");

  const streams = allStreams(config, contracts, client, env.RPC_URLS_A);
  const logged = new Map<string, number>();
  const report = (name: string, state: StreamState) => {
    const minutePassed = Date.now() - (logged.get(name) ?? 0) > 60_000;
    if (states.get(name)?.state !== state.state || (state.state === "catching-up" && minutePassed)) {
      log.info({ stream: name, ...state }, `stream is ${state.state}`);
      logged.set(name, Date.now());
    }
    states.set(name, state);
  };
  // One event in the whole history of a chain, so the ranges can be as long as an RPC allows.
  const reader = new LogReader(env.RPC_URLS_A, { sleep, maxRange: 10_000_000n });
  const fees = { client, reader, factory: config.uniswap.v3Factory, signal };
  const options = { db, client, log, signal, report, volumeBytes: env.DATABASE_VOLUME_BYTES };
  const work = [
    ...streams.map((stream) => follow(stream, options)),
    beat(db, "indexer", () => ({ streams: Object.fromEntries(states) }), log, signal),
    followLockTokens(db, client, log, signal),
    watchFeeTiers(fees, new Alarms(env.APP_ENV, log, db, env.ALERT_WEBHOOK_URL), log),
    pruneDaily(db, log, signal),
  ];
  // Registered last, so it runs first: the database closes only after the last transaction.
  life.onExit("work", () => Promise.allSettled(work));
  await Promise.all(work);
});
