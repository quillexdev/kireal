import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { alarms } from "@kireal/db";
import { createTestDatabase, type TestDatabase } from "@kireal/db/testing";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, inject, it } from "vitest";
import { Alarms } from "./alarms.ts";
import type { Log } from "./log.ts";

let database: TestDatabase;
let warnings: string[];
/** What arrived at the webhook, and what the webhook answers. */
let messages: string[];
let answer: number;
/** Some messages that it doesn't take in any case. */
let refuses: (text: string) => boolean;
const server = createServer(async (request, response) => {
  let body = "";
  for await (const part of request) body += part;
  const { text } = JSON.parse(body);
  messages.push(text);
  response.writeHead(refuses(text) ? 400 : answer).end();
});
let webhook: string;
beforeAll(async () => {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  webhook = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => server.close());
beforeEach(async () => {
  database = await createTestDatabase(inject("databaseUrl"));
  [warnings, messages, answer, refuses] = [[], [], 204, () => false];
});
afterEach(() => database.close());

/** One of the processes that write to this database. */
const replica = (url?: string) => {
  const log = { error() {}, warn: (_: unknown, text: string) => warnings.push(text) } as unknown as Log;
  return new Alarms("production", log, database.db, url);
};
const stored = () => database.db.select().from(alarms).orderBy(alarms.name);

describe("alarms in the database", () => {
  it("are counted over all replicas, with what the last one said", async () => {
    const [one, other] = [replica(), replica()];
    await one.raise("CHECK_DIFFERS", { block: 1n, token: "0xabc" });
    const [before] = await stored();
    expect(before).toMatchObject({ level: "critical", times: 1, detail: { block: "1", token: "0xabc" } });
    expect(before?.firstAt).toEqual(before?.lastAt);
    await Promise.all([one, other, one, other].map((alarm) => alarm.raise("CHECK_DIFFERS", { block: 2n })));
    await other.raise("BACKUP_FAILED", {});
    const rows = await stored();
    expect(rows).toMatchObject([
      { name: "BACKUP_FAILED", level: "medium", times: 1, detail: {} },
      { name: "CHECK_DIFFERS", level: "critical", times: 5, detail: { block: "2" } },
    ]);
    expect(rows[1]?.firstAt).toEqual(before?.firstAt);
    expect(Number(rows[1]?.lastAt)).toBeGreaterThan(Number(before?.lastAt));
    expect(warnings).toEqual([]);
  });

  it("don't fail without it, because the log has them too", async () => {
    await database.pool.query("drop table alarms");
    await replica().raise("LOCK_DRIFT", {});
    expect(warnings).toEqual(["couldn't store an alarm"]);
  });
});

describe("messages about alarms", () => {
  const later = (minutes: number) =>
    database.pool.query("update alarm_messages set sent_at = sent_at - make_interval(mins => $1)", [minutes]);

  it("go out once in 15 minutes, however many processes there are and however often they start again", async () => {
    const [one, other] = [replica(webhook), replica(webhook)];
    await Promise.all([one, other, one, other].map((alarms) => alarms.raise("ENGINE_HASH", { message: "wrong" })));
    expect(messages).toEqual(["[critical] ENGINE_HASH in production. message: wrong"]);
    await later(14);
    await replica(webhook).raise("ENGINE_HASH", {});
    expect(messages).toHaveLength(1);
    await later(2);
    await replica(webhook).raise("ENGINE_HASH", {});
    // Trouble that goes on is told again, although it never stopped being raised.
    expect(messages).toHaveLength(2);
    expect(await stored()).toMatchObject([{ name: "ENGINE_HASH", times: 6 }]);
  });

  it("have a quiet time for each thing that they are about", async () => {
    const autopilot = replica(webhook);
    for (const step of ["T5", "T6", "T5"]) await autopilot.raise("AUTOPILOT_STOPPED", { step }, step);
    expect(messages).toEqual(["T5", "T6"].map((step) => `[high] AUTOPILOT_STOPPED in production. step: ${step}`));
    expect(await stored()).toMatchObject([{ name: "AUTOPILOT_STOPPED", times: 3, detail: { step: "T5" } }]);
  });

  it("go out again at once if nobody has heard the last one, and whoever raises the alarm knows it", async () => {
    answer = 500;
    expect(await replica(webhook).raise("BACKUP_FAILED", {})).toBe(false);
    answer = 204;
    expect(await replica(webhook).raise("BACKUP_FAILED", {})).toBe(true);
    // Nothing is sent this time, because the last message is still fresh.
    expect(await replica(webhook).raise("BACKUP_FAILED", {})).toBe(true);
    expect(messages).toHaveLength(2);
    expect(warnings).toEqual(["couldn't send an alarm"]);
    // Without a webhook there's only the log, and that has it.
    expect(await replica().raise("BACKUP_FAILED", {})).toBe(true);
  });

  const sendAgain = () => Promise.all([1, 2, 3].map(() => replica(webhook).sendAgain()));

  it("are kept until somebody has them, and go out again even if nothing raises the alarm once more", async () => {
    answer = 500;
    expect(await replica(webhook).raise("ENGINES_DISAGREE", { a: "0x1" }, "0xabc")).toBe(false);
    await replica(webhook).sendAgain();
    answer = 204;
    // Whichever process looks for them first sends them, and only that one.
    await sendAgain();
    await sendAgain();
    const old = expect.stringMatching(
      /^\[critical\] ENGINES_DISAGREE in production\. a: 0x1 Raised at 20[-0-9T:.]+Z, but it couldn't be sent then\.$/,
    );
    expect(messages).toEqual(["[critical] ENGINES_DISAGREE in production. a: 0x1", old, old]);
    // The quiet time begins when people have it.
    expect(await replica(webhook).raise("ENGINES_DISAGREE", { a: "0x1" }, "0xabc")).toBe(true);
    expect(messages).toHaveLength(3);
  });

  it("go out later if their process ended while the webhook was still thinking", async () => {
    let arrived = () => {};
    const isThere = new Promise<void>((done) => {
      arrived = done;
    });
    const slow = createServer(() => arrived()).listen(0, "127.0.0.1");
    await once(slow, "listening");
    // It never gets an answer, and what comes after the time limit doesn't happen in a process that is gone.
    const raised = replica(`http://127.0.0.1:${(slow.address() as AddressInfo).port}`).raise("CHECK_DIFFERS", {});
    await isThere;
    // Until then, nobody else sends it, because the process may still wait.
    await sendAgain();
    expect(messages).toEqual([]);
    await later(1);
    await sendAgain();
    expect(messages).toEqual([expect.stringContaining("CHECK_DIFFERS in production. ")]);
    slow.closeAllConnections();
    slow.close();
    await raised;
  });

  it("don't wait for one that the webhook never takes", async () => {
    answer = 500;
    for (const about of ["one", "two", "three"]) await replica(webhook).raise("LOCK_DRIFT", { about }, about);
    refuses = (text) => text.includes("two");
    [answer, messages] = [204, []];
    await replica(webhook).sendAgain();
    await replica(webhook).sendAgain();
    const about = messages.map((text) => /about: (\w+)/.exec(text)?.[1]);
    expect(about.sort()).toEqual(["one", "three", "two", "two"]);
  });

  it("don't disturb anybody who looks for them without the database, or has no webhook", async () => {
    answer = 500;
    await replica(webhook).raise("LOCK_DRIFT", {});
    await replica().sendAgain();
    expect(messages).toHaveLength(1);
    await database.pool.query("drop table alarm_messages");
    warnings = [];
    await replica(webhook).sendAgain();
    expect(warnings).toEqual(["couldn't look for messages that nobody has got"]);
  });

  it("still go out if the database doesn't answer, but not every time", async () => {
    await database.pool.query("drop table alarm_messages");
    const alone = replica(webhook);
    for (const _ of [1, 2, 3]) expect(await alone.raise("LOCK_DRIFT", {})).toBe(true);
    expect(messages).toHaveLength(1);
    answer = 500;
    expect(await alone.raise("LOCK_DRIFT", {}, "another token")).toBe(false);
  });
});
