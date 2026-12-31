import type { Queries } from "@kireal/db";
import { alarmMessages, alarms } from "@kireal/db/schema";
import { and, eq, isNotNull, lt, sql } from "drizzle-orm";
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

/** The same alarm about the same thing goes to the webhook again only after this long. */
const QUIET_MINUTES = 15;
/** So many messages that nobody has got are tried at once. */
const MOST_AGAIN = 10;
/** Their process still waits for the webhook if they are younger than this. */
const isLeft = and(isNotNull(alarmMessages.unsent), lt(alarmMessages.sentAt, sql`now() - interval '1 minute'`));

/** Tells people about trouble: in the log, in the database, and through a webhook if there is one. */
export class Alarms {
  /** When this process sent what. It only counts while the database doesn't answer. */
  private readonly sent = new Map<string, number>();

  constructor(
    private readonly where: string,
    private readonly log: Log,
    private readonly db: Queries,
    private readonly webhook: string | undefined,
  ) {}

  /**
   * It never fails, and says whether people have it: the webhook has taken a message about this, now or not long ago, or
   * there is none, and people only look into the log. A process that ends right afterwards has to wait for it. `about` is
   * what the alarm is about, such as a step or a job. Each of them has a quiet time of its own.
   */
  async raise(name: AlarmName, detail: Detail, about = ""): Promise<boolean> {
    this.log.error({ alarm: name, severity: LEVELS[name], ...detail }, "alarm");
    const [isHeard] = await Promise.all([this.send(name, detail, about), this.keep(name, detail)]);
    return isHeard;
  }

  private async keep(name: AlarmName, detail: Detail): Promise<void> {
    const row = { level: LEVELS[name], detail: jsonValue(detail) };
    await this.db
      .insert(alarms)
      .values({ name, times: 1, ...row })
      .onConflictDoUpdate({ target: alarms.name, set: { ...row, times: sql`${alarms.times} + 1`, lastAt: sql`now()` } })
      .catch((err) => this.log.warn({ err }, "couldn't store an alarm"));
  }

  /**
   * Whether it's time to tell people again. Only one of all processes gets a yes, and the database remembers it, so a
   * service that starts over and over doesn't repeat itself either. It keeps the text too, until the webhook has it.
   */
  private async claim(name: AlarmName, about: string, text: string): Promise<boolean> {
    const key = `${name} ${about}`;
    const isQuiet = Date.now() - (this.sent.get(key) ?? 0) < QUIET_MINUTES * 60_000;
    // Before anything is awaited, so that two alarms in the same moment don't both see that nothing was sent.
    if (!isQuiet) this.sent.set(key, Date.now());
    const unsent = `${text} Raised at ${new Date().toISOString()}, but it couldn't be sent then.`;
    try {
      const claimed = await this.db
        .insert(alarmMessages)
        .values({ name, about, unsent })
        .onConflictDoUpdate({
          target: [alarmMessages.name, alarmMessages.about],
          set: { sentAt: sql`now()`, unsent },
          setWhere: lt(alarmMessages.sentAt, sql`now() - make_interval(mins => ${QUIET_MINUTES})`),
        })
        .returning({ name: alarmMessages.name });
      return claimed.length > 0;
    } catch {
      return !isQuiet;
    }
  }
  /** Writes down whether people have it. If they don't, the next message about the same thing may go out at once. */
  private async settle(name: string, about: string, isHeard: boolean): Promise<void> {
    if (!isHeard) this.sent.delete(`${name} ${about}`);
    try {
      await this.db
        .update(alarmMessages)
        .set(isHeard ? { unsent: null } : { sentAt: sql`'epoch'` })
        .where(and(eq(alarmMessages.name, name), eq(alarmMessages.about, about)));
    } catch {
      // Then a message comes twice, or the next one waits until the quiet time is over.
    }
  }

  private async send(name: AlarmName, detail: Detail, about: string): Promise<boolean> {
    if (!this.webhook) return true;
    const facts = Object.entries(detail).map(([key, value]) => `${key}: ${String(value)}`);
    const text = `[${LEVELS[name]}] ${name} in ${this.where}. ${facts.join(", ")}`.slice(0, 1_500);
    if (!(await this.claim(name, about, text))) return true;
    const isHeard = await this.post(this.webhook, text);
    await this.settle(name, about, isHeard);
    return isHeard;
  }

  /**
   * Sends what the webhook didn't take, and what a process had no time to send before it ended. A message can come twice
   * this way, but none is lost while the database is there. It never fails.
   */
  async sendAgain(): Promise<void> {
    if (!this.webhook) return;
    try {
      const old = await this.db
        .select()
        .from(alarmMessages)
        .where(isLeft)
        .orderBy(alarmMessages.sentAt)
        .limit(MOST_AGAIN);
      for (const { name, about } of old) {
        // Whoever sees it as left at this moment sends it, and nobody else.
        const [mine] = await this.db
          .update(alarmMessages)
          .set({ sentAt: sql`now()` })
          .where(and(eq(alarmMessages.name, name), eq(alarmMessages.about, about), isLeft))
          .returning({ text: alarmMessages.unsent });
        if (mine?.text) await this.settle(name, about, await this.post(this.webhook, mine.text));
      }
    } catch (err) {
      this.log.warn({ err }, "couldn't look for messages that nobody has got");
    }
  }

  private async post(webhook: string, text: string): Promise<boolean> {
    try {
      const response = await fetch(webhook, {
        method: "POST",
        headers: { "content-type": "application/json" },
        // Slack reads the first one, Discord the second one.
        body: JSON.stringify({ text, content: text }),
        signal: AbortSignal.timeout(5_000),
      });
      if (!response.ok) throw new Error(`The webhook answered ${response.status}`);
      return true;
    } catch (err) {
      this.log.warn({ err }, "couldn't send an alarm");
      return false;
    }
  }
}
