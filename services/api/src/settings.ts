import { type Database, settings } from "@kireal/db";
import { inArray } from "drizzle-orm";

export interface OpenState {
  /** Whether the site shows everything, or only that it opens soon. */
  readonly siteOpen: boolean;
  /** Whether people may create locks and anchors. It takes effect once the contracts exist. */
  readonly locksOpen: boolean;
}
export type SettingsReader = () => Promise<OpenState>;

/** Production opens in two steps that `ops` records here. Test environments are open from the start. */
export function settingsReader(db: Database, env: string, ttlMs = 5_000): SettingsReader {
  let known: { at: number; value: Promise<OpenState> } | undefined;
  const read = async (): Promise<OpenState> => {
    const rows = await db
      .select()
      .from(settings)
      .where(inArray(settings.key, ["site_open", "locks_open"]));
    const stored = new Map(rows.map((row) => [row.key, row.value]));
    const open = (key: string) => (stored.has(key) ? stored.get(key) === true : env !== "production");
    return { siteOpen: open("site_open"), locksOpen: open("locks_open") };
  };
  return () => {
    if (!known || Date.now() - known.at > ttlMs) {
      const value = read();
      known = { at: Date.now(), value };
      // A failure isn't worth remembering.
      value.catch(() => {
        known = undefined;
      });
    }
    return known.value;
  };
}
