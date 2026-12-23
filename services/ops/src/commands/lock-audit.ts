import type { Command } from "../context.ts";
import { lockAudit as audit } from "../jobs/lock-audit.ts";

/** lock-audit: compares the records of all locks with the contract now, and not only every hour. */
export const lockAudit: Command = (context) => audit(context);
