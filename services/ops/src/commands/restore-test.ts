import type { Command } from "../context.ts";
import { restoreTest as test } from "../jobs/backup.ts";

/** restore-test: restores the newest backup into a database of its own, and compares it with what it should hold. */
export const restoreTest: Command = (context) => test(context);
