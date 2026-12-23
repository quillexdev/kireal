import { serveHealth } from "@kireal/service-shared/health";
import { sleep } from "@kireal/service-shared/shutdown";
import { waitForChain } from "@kireal/service-shared/start";
import type { Command } from "../context.ts";

/** How long a service waits for its node before it goes on with what works without one. */
export const PATIENCE_MS = 10_000;

/**
 * Keeps the container ready for commands that are started in it with `railway ssh`. The ones that repair something are
 * needed most when the nodes or the database are away, so it doesn't depend on either of them.
 */
export const idle: Command = async ({ env, log, life, client, chain }) => {
  const { signal } = life;
  const onChain = waitForChain(client, chain.chainId, "RPC_URLS_A", { log, signal });
  // A node of another network ends this process here, before the deployment counts as healthy.
  await Promise.race([onChain, sleep(PATIENCE_MS, signal)]);
  const health = await serveHealth(env.PORT, {});
  life.onExit("health", () => health.close());
  log.info("waiting for commands");
  await new Promise<void>((done) => {
    if (signal.aborted) done();
    signal.addEventListener("abort", () => done(), { once: true });
  });
  return { passed: true, summary: {} };
};
