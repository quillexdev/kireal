import type { Log } from "./log.ts";

/** docs/14 section 1. */
export type AlarmName =
  | "ENGINES_DISAGREE"
  | "CHECK_DIFFERS"
  | "RECOMPUTE_MISMATCH"
  | "LOCK_DRIFT"
  | "ENGINE_HASH"
  | "SOURCES_DISAGREE"
  | "REPORT_FAILURES"
  | "INDEXER_LAG"
  | "BACKUP_FAILED";
const LEVELS: Record<AlarmName, "critical" | "high" | "medium"> = {
  ENGINES_DISAGREE: "critical",
  CHECK_DIFFERS: "critical",
  RECOMPUTE_MISMATCH: "critical",
  LOCK_DRIFT: "critical",
  ENGINE_HASH: "critical",
  SOURCES_DISAGREE: "high",
  REPORT_FAILURES: "high",
  INDEXER_LAG: "high",
  BACKUP_FAILED: "medium",
};
export interface RaisedAlarm {
  readonly level: "critical" | "high" | "medium";
  readonly times: number;
  readonly first: string;
  readonly last: string;
}

/** The same alarm goes to the webhook again only after this long. */
const QUIET_MS = 15 * 60_000;

/** Tells people about trouble: in the log, in the service's heartbeat, and through a webhook if there is one. */
export class Alarms {
  /** Everything since this process started. It's part of the heartbeat. */
  readonly raised: Partial<Record<AlarmName, RaisedAlarm>> = {};
  private readonly sent = new Map<AlarmName, number>();

  constructor(
    private readonly where: string,
    private readonly log: Log,
    private readonly webhook: string | undefined,
  ) {}

  raise(name: AlarmName, detail: Readonly<Record<string, unknown>>): void {
    const level = LEVELS[name];
    this.log.error({ alarm: name, severity: level, ...detail }, "alarm");
    const now = new Date().toISOString();
    const before = this.raised[name];
    this.raised[name] = { level, times: (before?.times ?? 0) + 1, first: before?.first ?? now, last: now };
    if (!this.webhook || Date.now() - (this.sent.get(name) ?? 0) < QUIET_MS) return;
    this.sent.set(name, Date.now());
    const failed = (reason: Record<string, unknown>) => {
      this.sent.delete(name);
      this.log.warn(reason, "couldn't send an alarm");
    };
    const facts = Object.entries(detail).map(([key, value]) => `${key}: ${String(value)}`);
    const text = `[${level}] ${name} in ${this.where}. ${facts.join(", ")}`.slice(0, 1_500);
    fetch(this.webhook, {
      method: "POST",
      headers: { "content-type": "application/json" },
      // Slack reads the first one, Discord the second one.
      body: JSON.stringify({ text, content: text }),
      signal: AbortSignal.timeout(5_000),
    }).then(
      (response) => {
        if (!response.ok) failed({ status: response.status });
      },
      (err) => failed({ err }),
    );
  }
}
