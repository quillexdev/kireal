import { isNodeTrouble } from "@kireal/chain";
import type { PublicClient } from "viem";
import type { z } from "zod";
import { readEnv, serviceVars } from "./env.ts";
import { createLog, type Log } from "./log.ts";
import { createLife, type Life, sleep } from "./shutdown.ts";

export interface Context<T extends z.ZodRawShape> {
  readonly env: z.output<z.ZodObject<typeof serviceVars & T>>;
  readonly log: Log;
  readonly life: Life;
}

/** Starts a service: reads its variables, then runs it until something ends the process. A command doesn't go on. */
export async function start<T extends z.ZodRawShape>(
  service: string,
  vars: T,
  run: (context: Context<T>) => Promise<void>,
  { goesOn = true } = {},
): Promise<void> {
  let env: Context<T>["env"];
  try {
    env = readEnv({ ...serviceVars, ...vars }) as Context<T>["env"];
  } catch (error) {
    // Only the names of variables are in this message.
    console.error(JSON.stringify({ level: "fatal", service, msg: (error as Error).message }));
    process.exit(1);
  }
  const { APP_ENV, APP_COMMIT, LOG_LEVEL } = env as z.output<z.ZodObject<typeof serviceVars>>;
  const log = createLog({ service, env: APP_ENV, commit: APP_COMMIT, level: LOG_LEVEL });
  const life = createLife(log, { goesOn });
  log.info("starting");
  try {
    await run({ env, log, life });
  } catch (error) {
    if (!life.signal.aborted) await life.stop("the service failed", error);
  }
}

/** An RPC of another network would give answers that look right, so this is checked before anything else. */
export async function assertChain(client: PublicClient, chainId: number, name: string): Promise<void> {
  const actual = await client.getChainId();
  if (actual !== chainId) throw new Error(`${name} is on chain ${actual}, not on ${chainId}`);
}

/** The same for services that go on forever. They wait for a node that doesn't answer, instead of giving up. */
export async function waitForChain(
  client: PublicClient,
  chainId: number,
  name: string,
  { log, signal, everyMs = 5_000 }: { readonly log: Log; readonly signal: AbortSignal; readonly everyMs?: number },
): Promise<void> {
  for (;;) {
    try {
      return await assertChain(client, chainId, name);
    } catch (err) {
      if (!isNodeTrouble(err)) throw err;
      log.warn({ err, source: name }, "the node doesn't answer");
    }
    await sleep(everyMs, signal);
    signal.throwIfAborted();
  }
}
