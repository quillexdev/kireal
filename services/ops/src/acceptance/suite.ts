import { inspect, isDeepStrictEqual } from "node:util";
import type { Log } from "@kireal/service-shared/log";

export interface CaseResult {
  readonly id: string;
  readonly title: string;
  readonly passed: boolean;
  /** What was measured, or what went wrong. */
  readonly detail: string;
  readonly ms: number;
}

/** The cases of one suite in docs/12. A failure doesn't stop the others, so one run shows everything that is wrong. */
export class Suite {
  private readonly done: CaseResult[] = [];
  /** Every case that the suite has here, also those that weren't wanted. */
  private readonly offered = new Set<string>();
  constructor(
    readonly name: string,
    private readonly log: Log,
    private readonly signal: AbortSignal,
    /** Somebody who is looking into a problem can run a few cases alone. Without this, all of them run. */
    private readonly only: ReadonlySet<string> | null = null,
  ) {}

  /** `run` throws if the case fails. What it returns says what was seen. */
  async test(id: string, title: string, run: () => Promise<string>): Promise<void> {
    this.signal.throwIfAborted();
    this.offered.add(id);
    if (this.only && !this.only.has(id)) return;
    const started = performance.now();
    const done = (passed: boolean, detail: string) =>
      this.add({ id, title, passed, detail, ms: Math.round(performance.now() - started) });
    try {
      done(true, await run());
    } catch (error) {
      this.signal.throwIfAborted();
      done(false, error instanceof Error ? error.message : String(error));
    }
  }

  /** Comes after the last case. A wanted name that no case has is a failure, or a slip of the pen would pass. */
  finish(): void {
    const detail = `The cases here are ${[...this.offered].join(", ")}`;
    for (const id of this.only ?? []) {
      if (!this.offered.has(id)) this.add({ id, title: "there is no such case", passed: false, detail, ms: 0 });
    }
  }

  private add(result: CaseResult): void {
    const kept = { ...result, detail: result.detail.slice(0, 1_000) };
    this.done.push(kept);
    this.log[kept.passed ? "info" : "error"](
      { suite: this.name, ...kept },
      kept.passed ? "case passed" : "case failed",
    );
  }

  /** In the order of their IDs. Cases may run at the same time. */
  get results(): readonly CaseResult[] {
    return this.done.toSorted((a, b) => a.id.localeCompare(b.id, "en", { numeric: true }));
  }
  get passed(): boolean {
    return this.results.length > 0 && this.results.every((result) => result.passed);
  }
}

const show = (value: unknown) => inspect(value, { depth: 6, breakLength: Infinity, maxArrayLength: 10 }).slice(0, 400);

/** Fails the case unless both values are exactly the same, field by field. */
export function equal<T>(actual: T, expected: T, what: string): void {
  if (!isDeepStrictEqual(actual, expected)) throw new Error(`${what}: got ${show(actual)}, expected ${show(expected)}`);
}
export function ensure(condition: boolean, what: string): asserts condition {
  if (!condition) throw new Error(what);
}
