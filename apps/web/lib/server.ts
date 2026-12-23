import "server-only";
import { type Config, getJson, paths } from "./api";
import { ApiError } from "./errors";

const ask = <T>(path: string, seconds: number) =>
  getJson<T>(path, { next: { revalidate: seconds }, signal: AbortSignal.timeout(2_500) });

/** Nobody sees on a page that this didn't work, so the log has to say it. What was looked up isn't written down. */
function tell(path: string, error: unknown): null {
  const why = error instanceof ApiError ? `${error.status} ${error.code}` : String(error);
  console.warn(`A page goes out without ${path.replace(/0x[0-9a-f]+/gi, "0x…")}: ${why}`);
  return null;
}

/**
 * What the server can put into a page before it's sent. It's a head start and never a condition: if the API is slow or
 * has had enough of this server, the page goes out without it, and the browser loads the data itself.
 */
export async function early<T>(path: string, seconds: number): Promise<T | null> {
  return ask<T>(path, seconds).catch((error: unknown) => tell(path, error));
}

/** The same for pages about one thing, which need to know if it doesn't exist. */
export async function earlyOrMissing<T>(path: string, seconds: number): Promise<T | "missing" | null> {
  return ask<T>(path, seconds).catch((error: unknown) =>
    error instanceof ApiError && error.status === 404 ? "missing" : tell(path, error),
  );
}

export const earlyConfig = () => early<Config>(paths.config(), 10);
