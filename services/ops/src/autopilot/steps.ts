import { type Database, launchSteps } from "@kireal/db";
import type { Hex } from "@kireal/engine";
import type { Alarms } from "@kireal/service-shared/alarms";
import { jsonValue } from "@kireal/service-shared/json";
import type { Launch } from "@kireal/service-shared/launch";
import { type Log, scrub } from "@kireal/service-shared/log";
import { type Life, sleep } from "@kireal/service-shared/shutdown";
import { eq } from "drizzle-orm";

/** A step as the launch page shows it. */
export type StepView = Launch["testnet"]["steps"][number];

/** What a step keeps for the next process. `note` and `tx` are shown on the launch page, so they never hold a secret. */
export interface Detail {
  readonly note?: string | null;
  readonly tx?: Hex | null;
  /** The commit that it ran with last. */
  readonly commit?: string;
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
  /** Whether its result only counts for the commit that it ran with. A new one starts it from nothing. */
  readonly everyCommit: boolean;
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

export interface MachineTools {
  readonly db: Database;
  readonly log: Log;
  readonly life: Pick<Life, "signal">;
  readonly commit: string;
  /** Told when a step stops and needs an agent, because nobody may be looking at the launch page then. */
  readonly alarms: Pick<Alarms, "raise">;
  /** Called after every change. */
  readonly changed: () => Promise<void>;
  /** How long to wait before looking again whether an agent has reset a step, or whether the database is back. */
  readonly pollMs?: number;
  readonly pauseMs?: number;
}

/** Runs the steps of docs/15 section 5. What they reach is kept in the table `launch_steps`, and survives a restart. */
export class Machine {
  private readonly rows = new Map<string, Row>();
  private readonly pollMs: number;
  private readonly pauseMs: number;

  constructor(
    private readonly steps: readonly Step[],
    private readonly tools: MachineTools,
  ) {
    this.pollMs = tools.pollMs ?? 10_000;
    this.pauseMs = tools.pauseMs ?? PAUSE_MS;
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

  /** With a new commit, everything starts again that isn't done, or whose result only counts for one commit. */
  async renew(): Promise<void> {
    const { commit, log } = this.tools;
    for (const { id, everyCommit } of this.steps) {
      const { state, detail } = this.row(id);
      if (state === "pending" || detail.commit === commit || (state === "done" && !everyCommit)) continue;
      log.info({ step: id, was: state, before: detail.commit, now: commit }, "a new commit starts this step again");
      await this.set(id, everyCommit ? NEW : { ...NEW, detail });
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
    const { alarms, life, log } = this.tools;
    for (;;) {
      const row = this.row(id);
      if (row.state === "done") return;
      if (row.state === "needs_agent") {
        await this.rest(this.pollMs);
        await this.look(id);
        continue;
      }
      await this.set(id, { state: "running", startedAt: row.startedAt ?? new Date() });
      log.info({ step: id, attempt: row.attempt + 1 }, "step started");
      try {
        await step.run(this.attemptAt(id));
        await this.set(id, { state: "done", finishedAt: new Date() });
        log.info({ step: id }, "step done");
      } catch (err) {
        // The next process goes on from here, so this isn't a failure.
        if (life.signal.aborted) throw err;
        const attempt = row.attempt + 1;
        const isLast = attempt >= step.attempts;
        const note = reasonOf(err);
        log.error({ err, step: id, attempt }, isLast ? "step needs an agent" : "step failed");
        await this.set(id, {
          state: isLast ? "needs_agent" : "waiting",
          attempt,
          detail: { ...this.detailOf(id), note },
        });
        if (isLast) await alarms.raise("AUTOPILOT_STOPPED", { step: id, note });
        else await this.rest(this.pauseMs);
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
    const { db, commit, changed } = this.tools;
    const row = { ...this.row(id), ...changes };
    const next = { ...row, detail: { ...(jsonValue(row.detail) as Detail), commit } };
    this.rows.set(id, next);
    await this.insist(() =>
      db
        .insert(launchSteps)
        .values({ id, ...next })
        .onConflictDoUpdate({ target: launchSteps.id, set: next }),
    );
    await changed();
  }

  /** Reads one step again, because the command `launch-reset` runs in another process. */
  private async look(id: string): Promise<void> {
    const { db } = this.tools;
    const [stored] = await this.insist(() => db.select().from(launchSteps).where(eq(launchSteps.id, id)));
    if (stored?.state !== "pending") return;
    await this.set(id, { ...NEW, detail: { ...(stored.detail as Detail), note: null } });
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

/** The first sentence of an error, without the address of a node, which can hold a key. */
export function reasonOf(error: unknown): string {
  const { shortMessage, message } = (error instanceof Error ? error : new Error(String(error))) as Error & {
    readonly shortMessage?: string;
  };
  return scrub((shortMessage ?? message).split("\n", 1)[0] as string).slice(0, 300);
}
