import { holdLock, LOCKS, waitForSchema } from "@kireal/db";
import { serveHealth } from "@kireal/service-shared/health";
import { sleep } from "@kireal/service-shared/shutdown";
import { waitForChain } from "@kireal/service-shared/start";
import { Autopilot } from "../autopilot/autopilot.ts";
import type { Command } from "../context.ts";
import { runJobs } from "../jobs/schedule.ts";
import { watchServices } from "../jobs/watch.ts";
import { PATIENCE_MS } from "./idle.ts";

/** Runs the launch (docs/15 section 5) and the regular jobs of `ops` for as long as the container lives. */
export const autopilot: Command = async (context) => {
  const { env, life, log, client, chain, database } = context;
  const { signal } = life;
  const onChain = waitForChain(client, chain.chainId, "RPC_URLS_A", { log, signal });
  // A node of another network ends this process here, before the deployment counts as healthy.
  await Promise.race([onChain, sleep(PATIENCE_MS, signal)]);
  const health = await serveHealth(env.PORT, {
    database: () => database.pool.query("select 1").then(() => true),
  });
  life.onExit("health", () => health.close());
  // It has to look while this process still waits for the database, or nobody hears that it's away.
  const watching = watchServices(context);
  life.onExit("watch", () => watching);
  await waitForSchema(database.pool, { signal });
  // During a deployment two of these containers run at the same time, but only one of them may send transactions.
  const lock = await holdLock(env.DATABASE_URL, LOCKS.autopilot, {
    signal,
    onLost: (error) => void life.stop("the autopilot's lock was lost", error),
  });
  life.onExit("lock", lock.release);
  log.info("the autopilot is on");
  const launch = async () => {
    await onChain;
    const pilot = new Autopilot(context);
    const steps = pilot.run().then(() => log.info("every step of this environment is done"));
    await Promise.all([steps, pilot.exchange()]);
  };
  // The jobs don't wait for a node. A backup doesn't need one, and the others are tried again until there is one.
  const work = [launch(), runJobs(context)];
  // Registered last, so it runs first: a step that is in the middle of something can still write that down.
  life.onExit("work", () => Promise.allSettled(work));
  await Promise.all(work);
  await new Promise<void>((done) => {
    if (signal.aborted) done();
    signal.addEventListener("abort", () => done(), { once: true });
  });
  return { passed: true, summary: {} };
};
