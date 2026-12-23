// What the tests of the jobs share: a context with a real database, a chain in memory, and a log that is kept.
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inspect } from "node:util";
import { MAINNET } from "@kireal/chain";
import { FakeChain } from "@kireal/chain/testing";
import { alarms } from "@kireal/db";
import type { TestDatabase } from "@kireal/db/testing";
import type { Address } from "@kireal/engine";
import { Alarms } from "@kireal/service-shared/alarms";
import type { Log } from "@kireal/service-shared/log";
import type { Life } from "@kireal/service-shared/shutdown";
import type { OpsContext } from "../context.ts";

/** Postgres lets everybody in here, so any password works. It must never be seen anywhere. */
export const PASSWORD = "do-not-show-this";
export const LOCKS = `0x${"10".repeat(20)}` as Address;

export interface TestContext {
  readonly context: OpsContext;
  readonly chain: FakeChain;
  /** The volume for backups. */
  readonly folder: string;
  /** Every line of the log, with everything in it. */
  readonly lines: string[];
  /** The alarms that were raised, with what they said. */
  raised(): Promise<{ readonly name: string; readonly times: number; readonly detail: unknown }[]>;
  /** What a deployment does: the signal first, and then everything that has to be done on the way out. */
  stop(): Promise<void>;
  close(): void;
}

export function testContext(database: TestDatabase, env: Partial<OpsContext["env"]> = {}): TestContext {
  const chain = new FakeChain();
  const folder = mkdtempSync(join(tmpdir(), "ops-jobs-"));
  const lines: string[] = [];
  const write = (level: string) => (fields: unknown, text: string) =>
    void lines.push(`${level} ${text} ${inspect(fields, { depth: 9 })}`);
  const log = { info: write("info"), warn: write("warn"), error: write("error") } as unknown as Log;
  const controller = new AbortController();
  const exits: (() => unknown)[] = [];
  const life: Life = {
    signal: controller.signal,
    onExit: (_, work) => void exits.push(work),
    stop: () => Promise.reject(new Error("No job may stop the process")),
  };
  const url = new URL(database.url);
  url.password = PASSWORD;
  const context = {
    env: {
      APP_ENV: "staging",
      APP_COMMIT: "c".repeat(40),
      DATABASE_URL: url.href,
      DATABASE_VOLUME_BYTES: 5_000_000_000,
      INTERNAL_HMAC_SECRET: "s".repeat(32),
      DATA_DIR: folder,
      BACKUP_DIR: folder,
      ...env,
    },
    log,
    life,
    chain: MAINNET,
    contracts: { locks: LOCKS },
    client: chain.client,
    database,
    alarms: new Alarms("staging", log, database.db, env.ALERT_WEBHOOK_URL),
  } as unknown as OpsContext;
  return {
    context,
    chain,
    folder,
    lines,
    raised: () => database.db.select({ name: alarms.name, times: alarms.times, detail: alarms.detail }).from(alarms),
    async stop() {
      controller.abort(new Error("SIGTERM"));
      for (const work of exits.reverse()) await work();
    },
    close: () => rmSync(folder, { recursive: true, force: true }),
  };
}

export interface TestWebhook {
  readonly url: string;
  /** What it answers. Anything but a success means that it doesn't take the message. */
  status: number;
  /** Every message that somebody has sent here, also those that it didn't take. */
  readonly messages: string[];
  close(): void;
}
/** Where the alarms go, instead of a chat. */
export async function testWebhook(): Promise<TestWebhook> {
  const messages: string[] = [];
  const server = createServer(async (request, response) => {
    let body = "";
    for await (const part of request) body += part;
    messages.push(JSON.parse(body).text);
    response.writeHead(webhook.status).end();
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address() as AddressInfo;
  const close = () => {
    server.closeAllConnections();
    server.close();
  };
  const webhook: TestWebhook = { url: `http://127.0.0.1:${port}`, status: 204, messages, close };
  return webhook;
}
