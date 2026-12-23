import { settings } from "@kireal/db";
import type { Command } from "../context.ts";

const KEY = "new_locks_paused";

/** Whether the website offers new locks. The contract has no switch: existing locks go on, and nobody can stop them. */
const pauseIs =
  (value: boolean): Command =>
  async ({ database: { db }, env, log }, args) => {
    if (args.length > 0) throw new Error("Usage: locks-pause | locks-resume. It's about all new locks, not about one");
    await db
      .insert(settings)
      .values({ key: KEY, value })
      .onConflictDoUpdate({ target: settings.key, set: { value, updatedAt: new Date() } });
    const next = value ? "locks-resume ends the pause" : "Nothing else has to be done";
    log.info({ website: env.WEB_URL, next }, "the page /locks/new follows within a minute");
    return { passed: true, summary: { newLocksPaused: value } };
  };

/** locks-pause: the website stops offering new locks. */
export const locksPause = pauseIs(true);
/** locks-resume: the website offers new locks again. */
export const locksResume = pauseIs(false);
