import { type Database, settings } from "@kireal/db";
import { memo } from "@kireal/service-shared/memo";
import { inArray } from "drizzle-orm";

export interface Settings {
  /** Whether the site shows everything, or only that it opens soon. */
  readonly siteOpen: boolean;
  /** Whether people may create locks and anchors. It takes effect once the contracts exist. */
  readonly locksOpen: boolean;
  /** Unix seconds. Null if `ops` hasn't written that down, which it only does in production. */
  readonly locksOpenSince: number | null;
  /** Whether the website stops offering new locks for a while. Existing ones work as before. */
  readonly newLocksPaused: boolean;
  /** What every page says first, and since when, in Unix seconds. */
  readonly notice: { readonly text: string; readonly since: number } | null;
  /** Locks that Kireal made to test itself. Public lists leave them out. */
  readonly hiddenLocks: readonly bigint[];
}
export type SettingsReader = () => Promise<Settings>;

const KEYS = ["site_open", "locks_open", "new_locks_paused", "notice", "hidden_locks"];
const seconds = (time: Date) => Math.floor(time.getTime() / 1000);

/** Production opens in two steps that `ops` records here. Test environments are open from the start. */
export function settingsReader(db: Database, env: string, ttlMs = 5_000): SettingsReader {
  return memo({ ttlMs }, async () => {
    const rows = await db.select().from(settings).where(inArray(settings.key, KEYS));
    const stored = new Map(rows.map((row) => [row.key, row.value]));
    const open = (key: string) => (stored.has(key) ? stored.get(key) === true : env !== "production");
    const hidden = stored.get("hidden_locks");
    const openedAt = rows.find(({ key, value }) => key === "locks_open" && value === true)?.updatedAt;
    const notice = rows.find(({ key }) => key === "notice");
    return {
      siteOpen: open("site_open"),
      locksOpen: open("locks_open"),
      locksOpenSince: openedAt ? seconds(openedAt) : null,
      newLocksPaused: stored.get("new_locks_paused") === true,
      notice: typeof notice?.value === "string" ? { text: notice.value, since: seconds(notice.updatedAt) } : null,
      hiddenLocks: Array.isArray(hidden) ? hidden.map(BigInt) : [],
    };
  });
}
