import "server-only";
import { memo } from "@kireal/service-shared/memo";
import { type Config, getJson, paths } from "./api";
import { ApiError } from "./errors";

/** Nobody likes to look at an empty window, so a page goes out after this time, with whatever is there. */
const PAGE_WAITS = 2_500;
/** A title may take longer: browsers get the page without it, and messengers keep the first one that they see. */
const TITLE_WAITS = 5_000;

const LATE = Symbol();
const late = (ms: number) => new Promise<typeof LATE>((resolve) => setTimeout(resolve, ms, LATE));
// What was looked up isn't written down.
const warn = (path: string, why: string) =>
  console.warn(`A page goes out without ${path.replace(/0x[0-9a-f]+/gi, "0x…")}: ${why}`);

/**
 * The API's answers, kept for a moment, because many pages need the same ones. Next.js could keep them too, but it gives
 * out an old answer once more before it asks for a new one. After a quiet night, that one would be from yesterday.
 */
const ask = memo({ ttlMs: 5_000, max: 200 }, async (path): Promise<unknown> => {
  try {
    return await getJson(path, { cache: "no-store", signal: AbortSignal.timeout(TITLE_WAITS) });
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) return "missing";
    // No page shows that this didn't work, so the log has to say it.
    warn(path, error instanceof ApiError ? `${error.status} ${error.code}` : String(error));
    return null;
  }
});

async function within<T>(path: string, ms: number): Promise<T | "missing" | null> {
  const answer = await Promise.race([ask(path), late(ms)]);
  if (answer !== LATE) return answer as T | "missing" | null;
  warn(path, `no answer after ${ms} ms`);
  return null;
}

/** For pages about one thing, which need to know if it doesn't exist. */
export const earlyOrMissing = <T>(path: string) => within<T>(path, PAGE_WAITS);

/** The same for `generateMetadata`. */
export const forTitle = <T>(path: string) => within<T>(path, TITLE_WAITS);

/**
 * What the server can put into a page before it's sent. It's a head start and never a condition: if the API is slow or
 * has had enough of this server, the page goes out without it, and the browser loads the data itself.
 */
export async function early<T>(path: string): Promise<T | null> {
  const answer = await earlyOrMissing<T>(path);
  return answer === "missing" ? null : answer;
}

export const earlyConfig = () => early<Config>(paths.config());
