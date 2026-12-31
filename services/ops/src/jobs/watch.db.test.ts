import { readFileSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { connect, heartbeats } from "@kireal/db";
import { createTestDatabase, type TestDatabase } from "@kireal/db/testing";
import { Alarms } from "@kireal/service-shared/alarms";
import { eq, sql } from "drizzle-orm";
import { afterEach, beforeEach, expect, inject, it, vi } from "vitest";
import { type TestContext, testContext } from "./testing.ts";
import { watchServices } from "./watch.ts";

let database: TestDatabase;
let test: TestContext;
/** Stands for the API and for the webhook. */
let server: Server;
let url: string;
/** What the API answers. */
let status: number;
/** How many messages the webhook won't take. */
let refused: number;
/** How many alarms there had been at the beginning of each look. */
let looks: number[];
let messages: string[];
/** Runs before the API answers, at the beginning of a look. */
let before: (look: number) => Promise<unknown>;
beforeEach(async () => {
  database = await createTestDatabase(inject("databaseUrl"));
  [status, refused, looks, messages, before] = [200, 0, [], [], async () => {}];
  server = createServer(async (request, response) => {
    if (request.method === "POST") {
      for await (const part of request) messages.push(JSON.parse(String(part)).text);
      return void response.writeHead(messages.length > refused ? 204 : 500).end();
    }
    expect(request.url).toBe("/readyz");
    looks.push(alarms().length);
    await before(looks.length);
    response.writeHead(status).end();
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  test = testContext(database, { PUBLIC_API_URL: url });
  await beat("indexer", 20);
  await beat("reporter", 100);
});
afterEach(async () => {
  await test.stop();
  test.close();
  server.closeAllConnections();
  server.close();
  await database.close();
});

/** The last sign of life of a service is this old. */
async function beat(service: string, seconds: number): Promise<void> {
  const at = sql`now() - make_interval(secs => ${seconds})`;
  await database.db
    .insert(heartbeats)
    .values({ service, version: "1.0.0", detail: {}, at })
    .onConflictDoUpdate({ target: heartbeats.service, set: { at } });
}
const alarms = () => test.lines.filter((line) => line.startsWith("error alarm"));
const isBack = (line: string) => line.startsWith("info a service is back");
const until = (check: () => unknown) => vi.waitFor(check, { timeout: 20_000, interval: 5 });
/** The context of a process that has a webhook, and maybe another database. */
function withWebhook({ database, env, log } = test.context) {
  const alarms = new Alarms("staging", log, database.db, url);
  return { ...test.context, database, env: { ...env, ALERT_WEBHOOK_URL: url }, alarms };
}

it("says nothing while everything is there, or away for a moment", async () => {
  // Two looks in a row find nothing, and then the service is back. Whoever reads the table counts as one look.
  before = async (look) => {
    status = look % 3 === 0 ? 200 : 503;
  };
  await database.pool.query(`
    alter table heartbeats rename to beats;
    create sequence looks;
    create view heartbeats as select service, case service
      when 'indexer' then now() - make_interval(secs => case nextval('looks') % 3 when 0 then 170 else 200 end)
      else at end as at from beats`);
  const done = watchServices(test.context, { everyMs: 1 });
  await until(() => expect(looks.length).toBeGreaterThan(12));
  await test.stop();
  await done;
  expect(test.lines).toEqual([]);
});

it("raises an alarm for each service that three looks in a row didn't find, and says when it's back", async () => {
  await beat("indexer", 200);
  await database.db.delete(heartbeats).where(eq(heartbeats.service, "reporter"));
  status = 503;
  void watchServices(test.context, { everyMs: 1 });
  await until(() => expect(looks.length).toBeGreaterThan(8));
  expect(looks.slice(0, 8)).toEqual([0, 0, 0, 3, 3, 3, 3, 3]);
  const [indexer, reporter, api] = alarms();
  expect(indexer).toMatch(/SERVICE_DOWN.*'high'.*'indexer'.*'Its last sign of life is 20\d seconds old'/s);
  expect(reporter).toMatch(/SERVICE_DOWN.*'reporter'.*'It has never written a sign of life'/s);
  expect(api).toMatch(/SERVICE_DOWN.*'api'.*'It answers 503'/s);

  await beat("indexer", 0);
  status = 200;
  await until(() => expect(test.lines.filter(isBack)).toHaveLength(2));
  // The next time that it's away is news again.
  await beat("indexer", 500);
  await until(() => expect(alarms()).toHaveLength(4));
  expect(alarms().at(-1)).toContain("'indexer'");
});

it("repeats an alarm after a day while the service stays away", async () => {
  status = 500;
  const started = Date.now();
  void watchServices(test.context, { everyMs: 5, againMs: 400 });
  await until(() => expect(alarms()).toHaveLength(3));
  expect(Date.now() - started).toBeGreaterThan(800);
  const [first, second] = alarms().map((line) => /since: '([^']+)'/.exec(line)?.[1]);
  expect(first).toBeDefined();
  expect(second).toBe(first);
});

it("tries again at the next look if the webhook doesn't take a message", async () => {
  // Each look tries twice: with a new alarm, and with the old message.
  [status, refused] = [503, 3];
  void watchServices(withWebhook(), { everyMs: 1 });
  await until(() => expect(looks.length).toBeGreaterThan(9));
  expect(looks.slice(0, 9)).toEqual([0, 0, 0, 1, 2, 3, 3, 3, 3]);
  expect(messages).toHaveLength(4);
  status = 200;
  await until(() => expect(test.lines.filter(isBack)).toHaveLength(1));
});

it("sends the messages of the other services that nobody has got", async () => {
  const nowhere = new Alarms("staging", test.context.log, database.db, "http://127.0.0.1:1");
  await nowhere.raise("ENGINES_DISAGREE", { b: "OVERFLOW" }, "0xabc");
  void watchServices(withWebhook(), { everyMs: 1 });
  await until(() => expect(messages).toHaveLength(1));
  await until(() => expect(looks.length).toBeGreaterThan(5));
  expect(messages).toEqual([expect.stringContaining("ENGINES_DISAGREE in staging. b: OVERFLOW Raised at 2")]);
});

it("works while the database is down, and then doesn't guess how the others are", async () => {
  const lost = connect("postgres://nobody:the-password@127.0.0.1:1/nothing", { name: "lost" });
  // The webhook doesn't take the first message, so it comes again.
  refused = 1;
  void watchServices(withWebhook({ ...test.context, database: lost }), { everyMs: 1 });
  await until(() => expect(messages).toHaveLength(2));
  await until(() => expect(looks.length).toBeGreaterThan(7));
  const message = expect.stringMatching(
    /^\[high\] SERVICE_DOWN in staging\. service: database, reason: It doesn't answer: .*REFUSED/,
  );
  expect(messages).toEqual([message, message]);
  expect(alarms()).toHaveLength(2);
  expect(test.lines.join()).not.toContain("the-password");
  await test.stop();
  await lost.close();
});

it("goes on where the last process stopped, because none of them lives long without the database", async () => {
  status = 503;
  const file = join(test.folder, "watch.json");
  const kept = () => JSON.parse(readFileSync(file, "utf8")).outages.api;
  /** One process after the other, on the same volume. */
  const run = async (until: () => Promise<unknown>, options: Parameters<typeof watchServices>[1]) => {
    const next = testContext(database, { PUBLIC_API_URL: url, DATA_DIR: test.folder });
    const done = watchServices(next.context, options);
    await until();
    await next.stop();
    await done;
    next.close();
    return next.lines.filter((line) => line.startsWith("error alarm"));
  };
  const started = Date.now();
  expect(await run(() => until(() => expect(kept().looks).toBe(2)), { everyMs: 500 })).toEqual([]);
  const { since } = kept();
  const told = await run(() => until(() => expect(kept().looks).toBe(3)), { everyMs: 500 });
  expect(told).toHaveLength(1);
  // Neither the time between two looks nor the beginning of the outage has started again.
  expect(Date.now() - started).toBeGreaterThan(990);
  expect(told[0]).toContain(since);
  expect(await run(() => until(() => expect(kept().looks).toBeGreaterThan(9)), { everyMs: 1 })).toEqual([]);
});

it("doesn't count what somebody saw hours ago, because nobody knows what happened since then", async () => {
  status = 503;
  const lookedAt = Date.now() - 2 * 3_600_000;
  const since = new Date(lookedAt).toISOString();
  const outages = { api: { looks: 2, since, toldAt: null } };
  writeFileSync(join(test.folder, "watch.json"), JSON.stringify({ lookedAt, outages }));
  void watchServices(test.context, { everyMs: 1 });
  await until(() => expect(alarms()).toHaveLength(1));
  // It has looked three times again, and says when that began.
  expect(looks.length).toBeGreaterThan(2);
  expect(alarms()[0]).toContain("since: '");
  expect(alarms()[0]).not.toContain(since);
});

it("does without its file if that is broken, or can't be written", async () => {
  status = 503;
  writeFileSync(join(test.folder, "watch.json"), '{"lookedAt": 1');
  void watchServices(test.context, { everyMs: 1 });
  await until(() => expect(alarms()).toHaveLength(1));
  await test.stop();

  const nowhere = testContext(database, { PUBLIC_API_URL: url, DATA_DIR: join(test.folder, "nowhere") });
  void watchServices(nowhere.context, { everyMs: 1 });
  await until(() => expect(nowhere.lines.filter((line) => line.startsWith("error alarm"))).toHaveLength(1));
  await nowhere.stop();
  nowhere.close();
  expect(nowhere.lines[0]).toContain("warn couldn't write down which services are away");
});

it("counts an API that nobody can reach", async () => {
  const context = { ...test.context, env: { ...test.context.env, PUBLIC_API_URL: "http://127.0.0.1:1" } };
  void watchServices(context, { everyMs: 1 });
  await until(() => expect(alarms()).toHaveLength(1));
  expect(alarms()[0]).toMatch(/'api'.*It doesn't answer: .*(REFUSED|bad port)/s);
});
