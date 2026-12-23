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
const server = createServer(async (request, response) => {
  let body = "";
  for await (const part of request) body += part;
  messages.push(JSON.parse(body).text);
  response.writeHead(answer).end();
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
  [warnings, messages, answer] = [[], [], 204];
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

  it("still go out if the database doesn't answer, but not every time", async () => {
    await database.pool.query("drop table alarm_messages");
    const alone = replica(webhook);
    for (const _ of [1, 2, 3]) expect(await alone.raise("LOCK_DRIFT", {})).toBe(true);
    expect(messages).toHaveLength(1);
    answer = 500;
    expect(await alone.raise("LOCK_DRIFT", {}, "another token")).toBe(false);
  });
});
