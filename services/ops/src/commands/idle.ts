import { serveHealth } from "@kireal/service-shared/health";
import type { Command } from "../context.ts";

/** Keeps the container ready for commands that are started in it with `railway ssh`. */
export const idle: Command = async ({ env, log, life, client, chain }) => {
  const health = await serveHealth(env.PORT, {
    rpc: () => client.getChainId().then((id) => id === chain.chainId),
  });
  life.onExit("health", () => health.close());
  log.info("waiting for commands");
  await new Promise<void>((done) => life.signal.addEventListener("abort", () => done(), { once: true }));
  return { passed: true, summary: {} };
};
