import "server-only";
import { type Config, getJson, paths } from "./api";
import { ApiError } from "./errors";

/**
 * What the server can put into a page before it's sent. It's a head start and never a condition: if the API is slow or
 * has had enough of this server, the page goes out without it, and the browser loads the data itself.
 */
export async function early<T>(path: string, seconds: number): Promise<T | null> {
  try {
    return await getJson<T>(path, { next: { revalidate: seconds }, signal: AbortSignal.timeout(2_500) });
  } catch {
    return null;
  }
}

/** The same for pages about one thing, which need to know if it doesn't exist. */
export async function earlyOrMissing<T>(path: string, seconds: number): Promise<T | "missing" | null> {
  try {
    return await getJson<T>(path, { next: { revalidate: seconds }, signal: AbortSignal.timeout(2_500) });
  } catch (error) {
    return error instanceof ApiError && error.status === 404 ? "missing" : null;
  }
}

export const earlyConfig = () => early<Config>(paths.config(), 10);
