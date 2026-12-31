// The unit tests don't know the site's short paths.
import { type Config, getJson, paths } from "../../lib/api";
import { queryOf } from "../../lib/query";

/** Why nothing can be locked on this site for now. Everything about the locks that exist goes on without looking at it. */
export const PAUSED = "New locks are paused on this site.";

const PATIENCE_MS = 8_000;
/**
 * Whether new locks are paused at this moment. The site only asks for its settings twice a minute, and nobody should
 * lock anything in between. If they are paused, the whole page learns it from this answer.
 */
export async function arePaused(): Promise<boolean> {
  const queryFn = ({ signal }: { readonly signal: AbortSignal }) => getJson<Config>(paths.config(), { signal });
  const config = await queryFn({ signal: AbortSignal.timeout(PATIENCE_MS) });
  if (config.newLocksPaused) queryOf({ queryKey: ["config"], queryFn }).setData(() => config);
  return config.newLocksPaused;
}
