import type { Log } from "./log.ts";

/** Railway waits 30 seconds between SIGTERM and SIGKILL. */
const LIMIT_MS = 25_000;

export interface Life {
  /** Aborted when the process should stop taking new work. */
  readonly signal: AbortSignal;
  /** Runs `work` on the way out, last in, first out. */
  onExit(name: string, work: () => Promise<unknown> | unknown): void;
  /** Stops the process in order. `error` makes it end with exit code 1, so that Railway starts it again. */
  stop(reason: string, error?: unknown): Promise<void>;
}

/** Handles the end of a process: a signal, a fatal error, or its own decision. */
export function createLife(log: Log): Life {
  const controller = new AbortController();
  const tasks: { name: string; work: () => unknown }[] = [];
  let stopping: Promise<void> | undefined;

  const run = async (reason: string, error?: unknown) => {
    if (error === undefined) log.info({ reason }, "stopping");
    else log.fatal({ reason, err: error }, "stopping after an error");
    controller.abort(new Error(reason));
    const timer = setTimeout(() => {
      log.error("work didn't finish in time");
      process.exit(1);
    }, LIMIT_MS);
    timer.unref();
    for (const { name, work } of tasks.reverse()) {
      try {
        await work();
      } catch (err) {
        log.error({ err, task: name }, "couldn't close cleanly");
      }
    }
    log.info("stopped");
    process.exit(error === undefined ? 0 : 1);
  };
  const stop = (reason: string, error?: unknown) => {
    stopping ??= run(reason, error);
    return stopping;
  };
  process.on("SIGTERM", () => void stop("SIGTERM"));
  process.on("SIGINT", () => void stop("SIGINT"));
  process.on("uncaughtException", (error) => void stop("uncaught exception", error));
  process.on("unhandledRejection", (error) => void stop("unhandled rejection", error));
  return {
    signal: controller.signal,
    onExit: (name, work) => void tasks.push({ name, work }),
    stop,
  };
}

/** Waits, but not longer than the process should live. It resolves either way: the caller looks at the signal. */
export function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener("abort", done, { once: true });
  });
}
