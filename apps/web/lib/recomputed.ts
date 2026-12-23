import type { Computed } from "@/workers/engine.worker";
import type { Report } from "./api";

/** Whether `whole` says everything that `part` says, and says the same. It may say more. */
function contains(whole: unknown, part: unknown): boolean {
  if (part === null || typeof part !== "object") return whole === part;
  if (whole === null || typeof whole !== "object") return false;
  if (Array.isArray(part) && !(Array.isArray(whole) && whole.length === part.length)) return false;
  return Object.entries(part).every(([key, value]) => contains((whole as Record<string, unknown>)[key], value));
}

export type Outcome = "match" | "other-file" | "other-numbers";
/**
 * What came out of computing a published report again. Its hash only speaks for its files, and the numbers on the site
 * come from the API, so they have to be the ones in the files too.
 */
export function outcomeOf(report: Report, { hash, view }: Computed): Outcome {
  if (hash !== report.hash) return "other-file";
  return contains(report, view) ? "match" : "other-numbers";
}
export const OUTCOMES: Readonly<Record<Outcome, string>> = {
  match: "Your browser computed the same report, byte for byte.",
  "other-file": "Your browser got a different result. Don't rely on this report, and tell us about it.",
  "other-numbers":
    "The report's file is right, but this site shows other numbers for it. Don't rely on them, and tell us about it.",
};
