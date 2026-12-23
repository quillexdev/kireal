import { getJson, type Job, paths } from "./api";
import { ApiError } from "./errors";
import { pause } from "./query";

/** How far a job is. */
export interface Stage {
  readonly at: "queued" | "reading" | "computing" | "checking";
  readonly block: string | null;
  /** It takes much longer than it should. */
  readonly isLate: boolean;
}

/** Most jobs begin at once, and a line that is gone right away only makes people nervous. */
const SHORT_WAIT_MS = 2_000;
const LATE_MS = 60_000;
/** So many questions in a row may stay without an answer. The job itself goes on. */
const MOST_FAILURES = 3;

/** The connection is gone for a moment, there were too many questions, or the API is just starting again. */
const isPassing = (error: unknown): error is ApiError =>
  error instanceof ApiError && (error.status === 0 || error.status === 429 || error.status >= 500);

/** Follows a job until there is a report, or a reason why there is none. Gives the hash of the report. */
export async function follow(id: string, onStage: (stage: Stage) => void, signal: AbortSignal): Promise<string> {
  const started = Date.now();
  let failures = 0;
  for (let wait = 500; ; wait = Math.min(1_500, wait * 1.2)) {
    try {
      const { state, hash, error, blockNumber } = await getJson<Job>(paths.job(id), { signal });
      failures = 0;
      if (state === "done" && hash) return hash;
      if (state === "failed" && error) throw new ApiError(error.code, 200, id, null, error.v2Pair, error.message);
      const waited = Date.now() - started;
      const isWorking = state === "computing" || state === "checking";
      const at = isWorking ? state : state === "queued" && waited > SHORT_WAIT_MS ? "queued" : "reading";
      onStage({ at, block: blockNumber, isLate: waited > LATE_MS });
      await pause(wait, signal);
    } catch (error) {
      if (!isPassing(error) || ++failures > MOST_FAILURES) throw error;
      await pause((error.retryAfter ?? 2 ** failures) * 1_000, signal);
    }
  }
}
