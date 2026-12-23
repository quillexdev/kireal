import type { Command } from "../context.ts";
import { recomputeAudit as audit } from "../jobs/recompute-audit.ts";

/** recompute-audit [minimum age in seconds]: computes some published reports again. The usual age is a day. */
export const recomputeAudit: Command = (context, [age]) => {
  if (age !== undefined && !/^\d+$/.test(age)) throw new Error("Usage: recompute-audit [minimum age in seconds]");
  return audit(context, age === undefined ? undefined : Number(age));
};
