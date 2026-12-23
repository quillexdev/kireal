import { readFileSync } from "node:fs";
import { relative, resolve } from "node:path";
import { reports } from "@kireal/db";
import type { Hex } from "@kireal/engine";
import { and, between, count, type SQL, sql } from "drizzle-orm";
import type { Command, OpsContext } from "../context.ts";
import { readText } from "./notice.ts";

const USAGE =
  "Usage: correct <where> [--dry-run] <text> | correct <where> [--dry-run] --clear. <where> is the hash of a report, " +
  "two blocks such as 1200-1350, or a file on the volume with one hash in each line";
const HASH = /^0x[0-9a-f]{64}$/i;

/**
 * correct <where> <text> | correct <where> --clear: says next to some reports what turned out to be wrong with them, and
 * how much (docs/13 section 6). Nothing else about a report ever changes. With --dry-run it only counts them.
 */
export const correct: Command = async (context, args) => {
  const { database, env, log } = context;
  const { db } = database;
  const isTrial = args.includes("--dry-run");
  const [where = "", ...rest] = args.filter((arg) => arg !== "--dry-run");
  const correction = rest.join() === "--clear" ? null : readText(rest, USAGE);
  const chosen = await choose(context, where);
  const change = and(chosen, sql`${reports.correction} is distinct from ${correction}`);
  const countOf = async (which: SQL | undefined) =>
    (await db.select({ reports: count() }).from(reports).where(which))[0]?.reports ?? 0;
  const found = await countOf(chosen);
  if (found === 0) throw new Error(`There is no report at the blocks ${where}. Nothing has changed`);
  const about = { where, correction, reports: found };
  if (isTrial) {
    log.info("nothing has changed. Without --dry-run, this command writes the text");
    return { passed: true, summary: { ...about, wouldChange: await countOf(change) } };
  }
  const { rowCount } = await db.update(reports).set({ correction }).where(change);
  log.info({ website: env.WEB_URL }, "the pages of these reports, /r/<hash>, follow within a minute");
  return { passed: true, summary: { ...about, changed: rowCount } };
};

/** The reports that somebody means. A hash that doesn't belong to one is a mistake, so nothing is done with the others. */
async function choose({ database: { db }, env }: OpsContext, where: string): Promise<SQL | undefined> {
  const [, first, last] = /^(\d{1,18})-(\d{1,18})$/.exec(where) ?? [];
  if (first && last) {
    if (BigInt(first) > BigInt(last)) throw new Error(`The first block of ${where} comes after the last one`);
    return between(reports.blockNumber, BigInt(first), BigInt(last));
  }
  const hashes = HASH.test(where) ? [where.toLowerCase() as Hex] : readHashes(env.DATA_DIR, where);
  const chosen = sql`${reports.hash} = any(${sql.param(hashes)}::text[])`;
  const known = new Set((await db.select({ hash: reports.hash }).from(reports).where(chosen)).map(({ hash }) => hash));
  const unknown = hashes.filter((hash) => !known.has(hash));
  if (unknown.length > 0) {
    const some = unknown.slice(0, 5).join(", ");
    throw new Error(`${unknown.length} of ${hashes.length} hashes aren't reports: ${some}. Nothing has changed`);
  }
  return chosen;
}

function readHashes(folder: string, name: string): Hex[] {
  const file = resolve(folder, name);
  if (name === "" || /^(0x|-)/.test(name)) throw new Error(USAGE);
  if (relative(folder, file).startsWith("..")) throw new Error(`The file has to be in ${folder}`);
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch (cause) {
    throw new Error(`There is no list of reports at ${file}. ${USAGE}`, { cause });
  }
  const lines = text.split(/\r?\n/);
  const hashes = new Set<Hex>();
  for (const [i, line] of lines.entries()) {
    const hash = line.trim();
    if (hash === "") continue;
    if (!HASH.test(hash)) throw new Error(`Line ${i + 1} of ${file} isn't the hash of a report. Nothing has changed`);
    hashes.add(hash.toLowerCase() as Hex);
  }
  if (hashes.size === 0) throw new Error(`${file} is empty`);
  return [...hashes];
}
