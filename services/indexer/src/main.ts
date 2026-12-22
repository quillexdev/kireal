import { createRpc, LogReader } from "@kireal/chain";
import { connect, holdLock, LOCKS, waitForSchema } from "@kireal/db";
import { chainVars, readChain } from "@kireal/service-shared/env";
import { serveHealth } from "@kireal/service-shared/health";
import { beat } from "@kireal/service-shared/heartbeat";
import { sleep } from "@kireal/service-shared/shutdown";
import { assertChain, start } from "@kireal/service-shared/start";
import { anchorStream } from "./anchors.ts";
import { blockTimes } from "./block-times.ts";
import { pruneDaily } from "./jobs/prune.ts";
import { lockStream } from "./locks.ts";
import { follow, type StreamState } from "./stream.ts";
import { v4PoolStream } from "./v4-pools.ts";

await start("indexer", chainVars, async ({ env, log, life }) => {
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
  const health = await serveHealth(env.PORT, async () => ({
    database: await pool.query("select 1").then(() => true),
    rpc: await client.getChainId().then((id) => id === config.chainId),
    started,
  }));
  life.onExit("health", () => health.close());

  await assertChain(client, config.chainId, "RPC_URLS_A");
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

  const times = blockTimes(client);
  const reader = () => new LogReader(env.RPC_URLS_A, { sleep });
  const streams = [
    v4PoolStream(config, reader()),
    lockStream(contracts.locks, config.poolManagerBlock, reader(), times),
    anchorStream(contracts.reports, config.poolManagerBlock, reader(), times),
  ];
  const logged = new Map<string, number>();
  const report = (name: string, state: StreamState) => {
    const minutePassed = Date.now() - (logged.get(name) ?? 0) > 60_000;
    if (states.get(name)?.state !== state.state || (state.state === "catching-up" && minutePassed)) {
      log.info({ stream: name, ...state }, `stream is ${state.state}`);
      logged.set(name, Date.now());
    }
    states.set(name, state);
  };
  const work = [
    ...streams.map((stream) => follow(stream, { db, client, log, signal, report })),
    beat(db, "indexer", () => ({ streams: Object.fromEntries(states) }), log, signal),
    pruneDaily(db, log, signal),
  ];
  // Registered last, so it runs first: the database closes only after the last transaction.
  life.onExit("work", () => Promise.allSettled(work));
  await Promise.all(work);
});
