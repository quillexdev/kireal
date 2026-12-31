import { type Database, launchSteps } from "@kireal/db";
import type { Address, Hex } from "@kireal/engine";
import type { Alarms } from "@kireal/service-shared/alarms";
import { jsonValue } from "@kireal/service-shared/json";
import type { Launch } from "@kireal/service-shared/launch";
import { type Log, scrub } from "@kireal/service-shared/log";
import { type Life, sleep } from "@kireal/service-shared/shutdown";
import { and, eq } from "drizzle-orm";

/** A step as the launch page shows it. */
export type StepView = Launch["testnet"]["steps"][number];

/** What a step keeps for the next process. `note` and `tx` are shown on the launch page, so they never hold a secret. */
export interface Detail {
  readonly note?: string | null;
  readonly tx?: Hex | null;
  /** The commit that it ran with last. */
  readonly commit?: string;
  /** The Treasury that it ran with last. The addresses of Kireal's contracts follow from it. */
  readonly treasury?: Address;
  readonly [key: string]: unknown;
}
export interface Attempt {
  readonly detail: Detail;
  /** Writes something down. A step that was waiting is running again. */
  keep(changes: Detail): Promise<void>;
  /** Says what the step is waiting for, and waits. */
  wait(note: string, ms: number): Promise<void>;
  /** Pauses without a word. */
  rest(ms: number): Promise<void>;
}
export interface Step {
  readonly id: string;
  /** How often it may fail before it stops and needs an agent. */
  readonly attempts: number;
  /** Whether its result only counts for the commit that it ran with. */
  readonly everyCommit: boolean;
  /**
   * The names of details that stay when the step starts from nothing: what is still true then, and what nobody could
   * find out again. All others are about the attempts before.
   */
  readonly keeps?: readonly string[];
  /**
   * Returns when the step is done, and throws if this attempt has failed. The process can end at any point of it, so
   * it always looks at what is already there before it does something.
   */
  readonly run: (attempt: Attempt) => Promise<void>;
}

interface Row {
  readonly state: StepView["state"];
  readonly attempt: number;
  readonly detail: Detail;
  readonly startedAt: Date | null;
  readonly finishedAt: Date | null;
}
const NEW: Row = { state: "pending", attempt: 0, detail: {}, startedAt: null, finishedAt: null };

/** How long a step rests after it has failed. */
const PAUSE_MS = 60_000;
/** How often people hear again that a step needs an agent. */
const REMIND_MS = 24 * 3_600_000;

export interface MachineTools {
  readonly db: Database;
  readonly log: Log;
  readonly life: Pick<Life, "signal">;
  readonly commit: string;
  readonly treasury: Address;
  /** Told while a step needs an agent, because nobody may be looking at the launch page then. */
  readonly alarms: Pick<Alarms, "raise">;
  /** Called after every change. */
  readonly changed: () => Promise<void>;
  /** How long to wait before looking again whether an agent has reset a step, or whether the database is back. */
  readonly pollMs?: number;
  readonly pauseMs?: number;
  readonly remindMs?: number;
}

/** Runs the steps of docs/15 section 5. What they reach is kept in the table `launch_steps`, and survives a restart. */
export class Machine {
  private readonly rows = new Map<string, Row>();
  private readonly pollMs: number;
  private readonly pauseMs: number;
  private readonly remindMs: number;
  /** When the webhook refused a message. The next one isn't sent at once. */
  private refusedAt = 0;

  constructor(
    private readonly steps: readonly Step[],
    private readonly tools: MachineTools,
  ) {
    this.pollMs = tools.pollMs ?? 10_000;
    this.pauseMs = tools.pauseMs ?? PAUSE_MS;
    this.remindMs = tools.remindMs ?? REMIND_MS;
  }

  /** Reads what earlier processes have reached. */
  async load(): Promise<void> {
    const { db } = this.tools;
    const stored = new Map((await this.insist(() => db.select().from(launchSteps))).map((row) => [row.id, row]));
    for (const { id } of this.steps) {
      const row = stored.get(id);
      if (!row) this.rows.set(id, NEW);
      else {
        const { attempt, startedAt, finishedAt } = row;
        const { state, detail } = row as Pick<Row, "state" | "detail">;
        this.rows.set(id, { state, attempt, detail, startedAt, finishedAt });
      }
    }
  }

  /**
   * With a new commit, everything starts from nothing that isn't done, or whose result only counts for one commit. A
   * step that is only waiting for its turn can still know something about an older one. With a new Treasury, everything
   * starts from nothing: it has no funds yet, and its contracts have other addresses.
   */
  async renew(): Promise<void> {
    const { commit, treasury, log } = this.tools;
    for (const step of this.steps) {
      const { id, everyCommit } = step;
      const { state, detail } = this.row(id);
      const isUntouched = state === "pending" && Object.keys(detail).length === 0;
      const isOther = detail.treasury !== undefined && detail.treasury !== treasury;
      const isValid = detail.commit === commit || (state === "done" && !everyCommit);
      if (isUntouched || (isValid && !isOther)) continue;
      const why = isOther ? "a new Treasury starts this step again" : "a new commit starts this step again";
      log.info({ step: id, was: state, before: detail.commit, now: commit }, why);
      await this.set(id, fromNothing(step, isOther ? {} : detail));
    }
  }

  get views(): StepView[] {
    return this.steps.map(({ id }) => {
      const { state, detail, startedAt, finishedAt } = this.row(id);
      const at = state === "done" ? finishedAt : startedAt;
      return {
        id,
        state,
        tx: detail.tx ?? null,
        note: detail.note ?? null,
        at: at && Math.floor(at.getTime() / 1_000),
      };
    });
  }
  stateOf(id: string): StepView["state"] {
    return this.row(id).state;
  }
  detailOf(id: string): Detail {
    return this.row(id).detail;
  }

  /** Runs a step until it's done. If it needs an agent, this waits for one, and nothing after it happens. */
  async finish(id: string): Promise<void> {
    const step = this.steps.find((step) => step.id === id);
    if (!step) throw new Error(`There is no step ${id}`);
    const { life, log } = this.tools;
    for (;;) {
      const row = this.row(id);
      if (row.state === "done") return;
      // Nothing begins any more in a process that is about to end.
      life.signal.throwIfAborted();
      if (row.state === "needs_agent") {
        await this.remind(id);
        await this.rest(this.pollMs);
        await this.look(step);
        continue;
      }
      await this.set(id, { state: "running", startedAt: row.startedAt ?? new Date() });
      log.info({ step: id, attempt: row.attempt + 1 }, "step started");
      try {
        await step.run(this.attemptAt(id));
        await this.set(id, { state: "done", finishedAt: new Date() });
        log.info({ step: id }, "step done");
      } catch (err) {
        // The next process goes on from here, so this isn't a failure, whatever the step says.
        life.signal.throwIfAborted();
        const attempt = row.attempt + 1;
        const isLast = attempt >= step.attempts;
        const note = reasonOf(err);
        log.error({ err, step: id, attempt }, isLast ? "step needs an agent" : "step failed");
        await this.set(id, {
          state: isLast ? "needs_agent" : "waiting",
          attempt,
          detail: { ...this.detailOf(id), note },
        });
        if (!isLast) await this.rest(this.pauseMs);
      }
    }
  }

  /** Runs a step that is already done once more. */
  async again(id: string): Promise<void> {
    await this.set(id, { ...NEW, detail: this.detailOf(id) });
    await this.finish(id);
  }

  private attemptAt(id: string): Attempt {
    const machine = this;
    return {
      get detail() {
        return machine.detailOf(id);
      },
      keep: (changes) => machine.set(id, { state: "running", detail: { ...machine.detailOf(id), ...changes } }),
      async wait(note, ms) {
        await machine.set(id, { state: "waiting", detail: { ...machine.detailOf(id), note } });
        await machine.rest(ms);
      },
      rest: (ms) => machine.rest(ms),
    };
  }

  private row(id: string): Row {
    const row = this.rows.get(id);
    if (!row) throw new Error(`Step ${id} hasn't been loaded`);
    return row;
  }

  private async set(id: string, changes: Partial<Row>): Promise<void> {
    const { db, commit, treasury, changed } = this.tools;
    const row = { ...this.row(id), ...changes };
    const next = { ...row, detail: { ...(jsonValue(row.detail) as Detail), commit, treasury } };
    this.rows.set(id, next);
    await this.insist(() =>
      db
        .insert(launchSteps)
        .values({ id, ...next })
        .onConflictDoUpdate({ target: launchSteps.id, set: next }),
    );
    await changed();
  }

  /** Says that a step needs an agent, and says it again once a day. A restart in between doesn't repeat it. */
  private async remind(id: string): Promise<void> {
    const { alarms, db } = this.tools;
    const row = this.row(id);
    const { note, toldAt } = row.detail;
    // A clock that was wrong once can have left a time that is far ahead. That mustn't keep it quiet for longer.
    if (typeof toldAt === "string" && Math.abs(Date.now() - Date.parse(toldAt)) < this.remindMs) return;
    if (Math.abs(Date.now() - this.refusedAt) < this.pauseMs) return;
    if (!(await alarms.raise("AUTOPILOT_STOPPED", { step: id, note }, id))) {
      this.refusedAt = Date.now();
      return;
    }
    const detail = { ...row.detail, toldAt: new Date().toISOString() };
    this.rows.set(id, { ...row, detail });
    // An agent can have reset it in the same moment, and then that counts.
    const isStuck = and(eq(launchSteps.id, id), eq(launchSteps.state, "needs_agent"));
    await this.insist(() => db.update(launchSteps).set({ detail }).where(isStuck));
  }

  /** Reads one step again, because the command `launch-reset` runs in another process. */
  private async look(step: Step): Promise<void> {
    const { db } = this.tools;
    const [stored] = await this.insist(() => db.select().from(launchSteps).where(eq(launchSteps.id, step.id)));
    if (stored?.state === "pending") await this.set(step.id, fromNothing(step, stored.detail as Detail));
  }

  /** Going on without having written something down could do it twice, so a missing database is waited for. */
  private async insist<T>(work: () => Promise<T>): Promise<T> {
    for (;;) {
      try {
        return await work();
      } catch (err) {
        this.tools.log.warn({ err }, "the database doesn't answer");
      }
      await this.rest(this.pollMs);
    }
  }

  private async rest(ms: number): Promise<void> {
    const { signal } = this.tools.life;
    await sleep(ms, signal);
    signal.throwIfAborted();
  }
}

/** A step at its beginning, with what stays of its details. */
function fromNothing({ keeps = [] }: Step, detail: Detail): Row {
  return { ...NEW, detail: Object.fromEntries(Object.entries(detail).filter(([name]) => keeps.includes(name))) };
}

/** The first sentence of an error, without the address of a node, which can hold a key. */
export function reasonOf(error: unknown): string {
  const { shortMessage, message } = (error instanceof Error ? error : new Error(String(error))) as Error & {
    readonly shortMessage?: string;
  };
  return scrub((shortMessage ?? message).split("\n", 1)[0] as string).slice(0, 300);
}
