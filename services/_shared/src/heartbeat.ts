import { type Database, heartbeats } from "@kireal/db";
import { jsonValue } from "./json.ts";
import type { Log } from "./log.ts";
import { sleep } from "./shutdown.ts";
import { VERSION } from "./version.ts";

const EVERY_MS = 30_000;

/** Says every 30 seconds that this service is alive, with a few facts for the status page. */
export async function beat(
  db: Database,
  service: string,
  detail: () => Record<string, unknown>,
  log: Log,
  signal: AbortSignal,
): Promise<void> {
  while (!signal.aborted) {
    const row = { version: VERSION, detail: jsonValue(detail()), at: new Date() };
    await db
      .insert(heartbeats)
      .values({ service, ...row })
      .onConflictDoUpdate({ target: heartbeats.service, set: row })
      .catch((err) => log.warn({ err }, "couldn't write the heartbeat"));
    await sleep(EVERY_MS, signal);
  }
}
