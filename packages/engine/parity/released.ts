import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, renameSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = new URL("../../../", import.meta.url);
const here = (path: string) => fileURLToPath(new URL(path, root));

/** The second engine from the release, with a copy that stays on this computer. A program with another hash isn't used. */
export function releasedEngine(): string {
  const { sha256 } = JSON.parse(readFileSync(here("engine/release.json"), "utf8")).engine;
  const kept = join(tmpdir(), `kireal_engine-${sha256}`);
  const isRight = (path: string) =>
    existsSync(path) && createHash("sha256").update(readFileSync(path)).digest("hex") === sha256;
  const known = [kept, `/work/engine/${sha256}`].find(isRight);
  if (known) return known;
  // It checks the hash by itself. Under its own name first, because other processes may look for it at the same time.
  const fresh = `${kept}.${process.pid}`;
  execFileSync(process.execPath, [here("services/reporter/fetch-engine.mjs"), here("engine/release.json"), fresh]);
  renameSync(fresh, kept);
  return kept;
}
