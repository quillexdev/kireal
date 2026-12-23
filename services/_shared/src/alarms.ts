import type { Queries } from "@kireal/db";
import { alarms } from "@kireal/db/schema";
import { sql } from "drizzle-orm";
import { jsonValue } from "./json.ts";
import type { Log } from "./log.ts";

/** docs/14 section 1. */
const LEVELS = {
  ENGINES_DISAGREE: "critical",
  CHECK_DIFFERS: "critical",
  RECOMPUTE_MISMATCH: "critical",
  LOCK_DRIFT: "critical",
  ENGINE_HASH: "critical",
  INDEX_GAP: "critical",
  SOURCES_DISAGREE: "high",
  AUTOPILOT_STOPPED: "high",
  REPORT_FAILURES: "high",
  INDEXER_LAG: "high",
  DATABASE_FULL: "high",
  NEW_FEE_TIER: "high",
  SERVICE_DOWN: "high",
  JOB_OVERDUE: "high",
  BACKUP_FAILED: "medium",
} as const;
export type AlarmName = keyof typeof LEVELS;
type Detail = Readonly<Record<string, unknown>>;

/** The same alarm goes to the webhook again only after this long. */
const QUIET_MS = 15 * 60_000;

/** Tells people about trouble: in the log, in the database, and through a webhook if there is one. */
export class Alarms {
  private readonly sent = new Map<AlarmName, number>();

  constructor(
    private readonly where: string,
    private readonly log: Log,
    private readonly db: Queries,
    private readonly webhook: string | undefined,
  ) {}

  /** It never fails. A process that ends right afterwards has to wait for it. */
  async raise(name: AlarmName, detail: Detail): Promise<void> {
    this.log.error({ alarm: name, severity: LEVELS[name], ...detail }, "alarm");
    await Promise.all([this.keep(name, detail), this.send(name, detail)]);
  }

  private async keep(name: AlarmName, detail: Detail): Promise<void> {
    const row = { level: LEVELS[name], detail: jsonValue(detail) };
    await this.db
      .insert(alarms)
      .values({ name, times: 1, ...row })
      .onConflictDoUpdate({ target: alarms.name, set: { ...row, times: sql`${alarms.times} + 1`, lastAt: sql`now()` } })
      .catch((err) => this.log.warn({ err }, "couldn't store an alarm"));
  }

  private async send(name: AlarmName, detail: Detail): Promise<void> {
    if (!this.webhook || Date.now() - (this.sent.get(name) ?? 0) < QUIET_MS) return;
    this.sent.set(name, Date.now());
    const facts = Object.entries(detail).map(([key, value]) => `${key}: ${String(value)}`);
    const text = `[${LEVELS[name]}] ${name} in ${this.where}. ${facts.join(", ")}`.slice(0, 1_500);
    try {
      const response = await fetch(this.webhook, {
        method: "POST",
        headers: { "content-type": "application/json" },
        // Slack reads the first one, Discord the second one.
        body: JSON.stringify({ text, content: text }),
        signal: AbortSignal.timeout(5_000),
      });
      if (!response.ok) throw new Error(`The webhook answered ${response.status}`);
    } catch (err) {
      this.sent.delete(name);
      this.log.warn({ err }, "couldn't send an alarm");
    }
  }
}
