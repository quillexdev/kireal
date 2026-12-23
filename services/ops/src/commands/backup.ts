import type { Command } from "../context.ts";
import { backup as make } from "../jobs/backup.ts";

/** backup: writes the whole database into a file on the volume now, and not only every day. */
export const backup: Command = (context) => make(context);
