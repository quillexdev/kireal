import { settings } from "@kireal/db";
import { createTestDatabase, type TestDatabase } from "@kireal/db/testing";
import { scrub } from "@kireal/service-shared/log";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, inject, it } from "vitest";
import { type TestContext, testContext } from "../jobs/testing.ts";
import { correct } from "./correct.ts";
import { locksPause, locksResume } from "./locks-pause.ts";
import { notice } from "./notice.ts";

let database: TestDatabase;
let test: TestContext;
beforeEach(async () => {
  database = await createTestDatabase(inject("databaseUrl"));
  test = testContext(database, { WEB_URL: "https://website.test" });
});
afterEach(async () => {
  test.close();
  await database.close();
});

const read = async (key: string) => (await database.db.select().from(settings).where(eq(settings.key, key)))[0] ?? null;

describe("a notice", () => {
  it("stands on the website from the moment when it was written until it's taken away", async () => {
    const old = new Date(Date.UTC(2020, 0, 1));
    await database.db.insert(settings).values({ key: "notice", value: "Something from last year", updatedAt: old });
    const begun = Date.now();
    const text = "Lock 12's page shows a wrong date. We're working on it";
    const { summary } = await notice(test.context, [text]);
    expect(summary).toEqual({ notice: text, before: "Something from last year" });
    const row = await read("notice");
    expect(row?.value).toBe(text);
    // The page says since when it has been there.
    expect(Math.abs(Number(row?.updatedAt) - begun)).toBeLessThan(60_000);

    expect((await notice(test.context, ["--clear"])).summary).toEqual({ notice: null, before: text });
    expect(await read("notice")).toBeNull();
    expect((await notice(test.context, ["--clear"])).summary).toEqual({ notice: null, before: null });
  });

  it("can come in one piece or word by word, as OPS_COMMAND gives it", async () => {
    await notice(test.context, ["  We", "read", "the", "pools", "again. "]);
    expect((await read("notice"))?.value).toBe("We read the pools again.");
  });

  it("is one line of at most 300 characters that everybody can see", async () => {
    const longest = "🔒".repeat(300);
    await notice(test.context, [longest]);
    const wrong: Record<string, readonly string[]> = {
      "Usage: notice": [],
      "Usage: notice <text>": ["  "],
      "Usage: notice <text> | notice --clear": ["--claer"],
      "line break": ["First\nSecond"],
      "invisible sign": ["We \u202eere"],
      "another invisible sign": ["Zero\u200bwidth"],
      "301 characters": [`${longest}x`],
    };
    for (const [message, args] of Object.entries(wrong)) {
      await expect(notice(test.context, args), message).rejects.toThrow(message);
    }
    for (const sign of ["\t", "\0", "\u001b[2J", "\u2028", "\u0085"]) {
      await expect(notice(test.context, [`A${sign}B`])).rejects.toThrow("invisible sign");
    }
    expect((await read("notice"))?.value).toBe(longest);
  });
});

it("new locks can be paused and come back, and the locks themselves have nothing to do with it", async () => {
  await locksPause(test.context, []);
  expect((await read("new_locks_paused"))?.value).toBe(true);
  await locksResume(test.context, []);
  expect((await read("new_locks_paused"))?.value).toBe(false);
  // Somebody who names a lock expects something else.
  for (const command of [locksPause, locksResume]) {
    await expect(command(test.context, ["12"])).rejects.toThrow("all new locks, not about one");
  }
  expect((await read("new_locks_paused"))?.value).toBe(false);
  expect(await database.db.select().from(settings)).toHaveLength(1);
});

it("a change says where it can be seen, and the log leaves that as it is", async () => {
  await database.pool.query(`
    insert into reports (hash, token, quote, block_number, block_time, snapshot_hash, snapshot_gzip, result_gzip,
        raw_bytes, sellable, face, exit_full, exit_full_known, chain_check, checks, meta)
      values ('0x${"1".repeat(64)}', 'token', 'ETH', 7, 7, 'snapshot', '\\x00', '\\x00', 1, 1, 1, 1, true, 'match',
        '[]', '{}')`);
  await notice(test.context, ["We read the pools again"]);
  await locksPause(test.context, []);
  await locksResume(test.context, []);
  await correct(test.context, ["7-7", "The value is 1% too high"]);
  expect(test.lines).toHaveLength(4);
  for (const line of test.lines) {
    expect(line).toContain("https://website.test");
    // It removes the path of every URL.
    expect(scrub(line)).toBe(line);
  }
});
