import { settings } from "@kireal/db";
import { eq } from "drizzle-orm";
import type { Command } from "../context.ts";

const KEY = "notice";
const LONGEST = 300;

/**
 * A text that people will read on the website: one line, without anything that can't be seen. It arrives as one argument
 * or as one for each word. `usage` is the answer to anything that isn't a text.
 */
export function readText(args: readonly string[], usage: string): string {
  const text = args.join(" ").trim();
  // Whoever has mistyped an option doesn't want to publish it.
  if (text === "" || text.startsWith("-")) throw new Error(usage);
  // Line breaks, and also signs that hide or turn around what comes after them.
  if (/[\p{C}\p{Zl}\p{Zp}]/u.test(text)) throw new Error("The text has a line break or another invisible sign in it");
  const { length } = [...text];
  if (length > LONGEST) throw new Error(`The text has ${length} characters. More than ${LONGEST} aren't possible`);
  return text;
}

/** notice <text> | notice --clear: what every page of the website says first, until it's taken away again. */
export const notice: Command = async ({ database: { db }, env, log }, args) => {
  const value = args.join() === "--clear" ? null : readText(args, "Usage: notice <text> | notice --clear");
  const [before] = await db.select({ value: settings.value }).from(settings).where(eq(settings.key, KEY));
  if (value === null) await db.delete(settings).where(eq(settings.key, KEY));
  else {
    await db
      .insert(settings)
      .values({ key: KEY, value })
      .onConflictDoUpdate({ target: settings.key, set: { value, updatedAt: new Date() } });
  }
  // The API and the website's server keep an answer for some seconds, and an open page asks again after half a minute.
  log.info({ website: env.WEB_URL }, "every page follows within a minute");
  return { passed: true, summary: { notice: value, before: before?.value ?? null } };
};
