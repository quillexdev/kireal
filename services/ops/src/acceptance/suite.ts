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
    if (this.only && !this.only.has(id)) return;
    const started = performance.now();
    const done = (passed: boolean, detail: string) => {
      const result = { id, title, passed, detail: detail.slice(0, 1_000), ms: Math.round(performance.now() - started) };
      this.done.push(result);
      this.log[passed ? "info" : "error"]({ suite: this.name, ...result }, passed ? "case passed" : "case failed");
    };
    try {
      done(true, await run());
    } catch (error) {
      this.signal.throwIfAborted();
      done(false, error instanceof Error ? error.message : String(error));
    }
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
