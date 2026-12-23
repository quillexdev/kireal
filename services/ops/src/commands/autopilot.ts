import { holdLock, LOCKS, waitForSchema } from "@kireal/db";
import { serveHealth } from "@kireal/service-shared/health";
import { Autopilot } from "../autopilot/autopilot.ts";
import type { Command } from "../context.ts";
import { runJobs } from "../jobs/schedule.ts";

/** Runs the launch (docs/15 section 5) and the regular jobs of `ops` for as long as the container lives. */
export const autopilot: Command = async (context) => {
  const { env, life, log, client, chain, database } = context;
  const { signal } = life;
  const health = await serveHealth(env.PORT, {
    database: () => database.pool.query("select 1").then(() => true),
    rpc: () => client.getChainId().then((id) => id === chain.chainId),
  });
  life.onExit("health", () => health.close());
  await waitForSchema(database.pool, { signal });
  // During a deployment two of these containers run at the same time, but only one of them may send transactions.
  const lock = await holdLock(env.DATABASE_URL, LOCKS.autopilot, {
    signal,
    onLost: (error) => void life.stop("the autopilot's lock was lost", error),
  });
  life.onExit("lock", lock.release);
  log.info("the autopilot is on");
  const pilot = new Autopilot(context);
  const launch = pilot.run().then(() => log.info("every step of this environment is done"));
  const work = [launch, pilot.exchange(), runJobs(context)];
  // Registered last, so it runs first: a step that is in the middle of something can still write that down.
  life.onExit("work", () => Promise.allSettled(work));
  await Promise.all(work);
  await new Promise<void>((done) => {
    if (signal.aborted) done();
    signal.addEventListener("abort", () => done(), { once: true });
  });
  return { passed: true, summary: {} };
};
