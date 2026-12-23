import type { Command } from "../context.ts";
import { indexCheck as check } from "../jobs/index-check.ts";

/** index-check: compares the v4 pools in the index with the second source, from where the last run has ended. */
export const indexCheck: Command = (context) => check(context);
