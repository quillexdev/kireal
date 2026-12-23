import { alarmMessages } from "@kireal/db";
import { createTestDatabase, type TestDatabase } from "@kireal/db/testing";
import { eq, sql } from "drizzle-orm";
import { afterEach, beforeEach, expect, inject, it } from "vitest";
import { raiseDaily } from "./daily-alarm.ts";
import { type TestContext, testContext, testWebhook } from "./testing.ts";

let database: TestDatabase;
let test: TestContext;
beforeEach(async () => {
  database = await createTestDatabase(inject("databaseUrl"));
  test = testContext(database);
});
afterEach(async () => {
  test.close();
  await database.close();
});

const raise = (about: string) => raiseDaily(test.context, "JOB_OVERDUE", { job: about }, about);
const times = async () => (await test.raised())[0]?.times;

it("tells people once a day about each thing, whoever notices it", async () => {
  await Promise.all([raise("a"), raise("a"), raise("a"), raise("b")]);
  await raise("a");
  expect(await times()).toBe(2);
  const { about, sentAt } = alarmMessages;
  const makeOlder = (hours: number) =>
    database.db.update(alarmMessages).set({ sentAt: sql`${sentAt} - make_interval(hours => ${hours})` });
  await makeOlder(23);
  await raise("a");
  expect(await times()).toBe(2);
  await makeOlder(2).where(eq(about, "a, once a day"));
  await Promise.all([raise("a"), raise("a"), raise("b")]);
  expect(await times()).toBe(3);
});

it("tells them the next time that somebody notices it, if the webhook didn't take the message", async () => {
  const webhook = await testWebhook();
  test.close();
  test = testContext(database, { ALERT_WEBHOOK_URL: webhook.url });
  try {
    webhook.status = 500;
    await raise("a");
    await raise("a");
    expect(webhook.messages).toHaveLength(2);
    webhook.status = 204;
    await Promise.all([raise("a"), raise("a"), raise("a")]);
    await raise("a");
    expect(webhook.messages).toEqual(Array(3).fill("[high] JOB_OVERDUE in staging. job: a"));
    expect(await times()).toBe(3);
  } finally {
    webhook.close();
  }
});

it("fails if nobody can say when people heard about it last", async () => {
  await database.pool.query("alter table alarm_messages rename to away");
  await expect(raise("a")).rejects.toThrow();
  expect(test.lines).toEqual([]);
});
