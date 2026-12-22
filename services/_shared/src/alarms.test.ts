import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { createServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { setTimeout as sleep } from "node:timers/promises";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type AlarmName, Alarms } from "./alarms.ts";
import type { Log } from "./log.ts";

/** docs/14 section 1. */
const LEVELS: Record<AlarmName, string> = {
  ENGINES_DISAGREE: "critical",
  CHECK_DIFFERS: "critical",
  RECOMPUTE_MISMATCH: "critical",
  LOCK_DRIFT: "critical",
  ENGINE_HASH: "critical",
  SOURCES_DISAGREE: "high",
  REPORT_FAILURES: "high",
  INDEXER_LAG: "high",
  BACKUP_FAILED: "medium",
};
const NAMES = Object.keys(LEVELS) as AlarmName[];

const closing: (() => void)[] = [];
afterEach(() => {
  vi.useRealTimers();
  for (const close of closing.splice(0)) close();
});

/** A webhook on this computer. It keeps what it gets, and answers as the test wants. */
async function webhook(answer = (response: ServerResponse) => void response.writeHead(204).end()) {
  const got: { method?: string; type?: string; body: { text: string; content: string } }[] = [];
  const server = createServer(async (request, response) => {
    let body = "";
    for await (const part of request) body += part;
    got.push({ method: request.method, type: request.headers["content-type"], body: JSON.parse(body) });
    answer(response);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  closing.push(() => {
    server.close();
    server.closeAllConnections();
  });
  const names = () => got.map(({ body }) => NAMES.find((name) => body.text.includes(name))).sort();
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/key`, got, names };
}

/** Keeps every line, by its level. */
function lines() {
  const errors: Record<string, unknown>[] = [];
  const warnings: Record<string, unknown>[] = [];
  const log = {
    error: (line: Record<string, unknown>) => errors.push(line),
    warn: (line: Record<string, unknown>) => warnings.push(line),
  } as unknown as Log;
  return { errors, warnings, log };
}

describe("alarms", () => {
  it("have the levels of the specification, and are always logged and counted", () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2027-01-10T12:00:00Z") });
    const { errors, log } = lines();
    const alarms = new Alarms("production", log, undefined);
    for (const name of NAMES) alarms.raise(name, { token: "0xabc" });
    vi.setSystemTime(new Date("2027-01-10T12:00:07Z"));
    alarms.raise("LOCK_DRIFT", { token: "0xdef" });

    const first = "2027-01-10T12:00:00.000Z";
    expect(alarms.raised).toEqual({
      ...Object.fromEntries(NAMES.map((name) => [name, { level: LEVELS[name], times: 1, first, last: first }])),
      LOCK_DRIFT: { level: "critical", times: 2, first, last: "2027-01-10T12:00:07.000Z" },
    });
    expect(errors.map(({ alarm, token }) => [alarm, token])).toEqual([
      ...NAMES.map((name) => [name, "0xabc"]),
      ["LOCK_DRIFT", "0xdef"],
    ]);
  });

  it("stand in the log at the level error, where everybody looks for trouble", () => {
    const at = (file: string) => JSON.stringify(new URL(file, import.meta.url).href);
    const script = `
      import { Alarms } from ${at("./alarms.ts")};
      import { createLog } from ${at("./log.ts")};
      const log = createLog({ service: "reporter", env: "production", commit: "abcdef0" });
      new Alarms("production", log, undefined).raise("CHECK_DIFFERS", { token: "0xabc" });
    `;
    const node = ["--experimental-transform-types", "--no-warnings", "--input-type=module", "--eval", script];
    const line = execFileSync(process.execPath, node, { encoding: "utf8" });
    expect(JSON.parse(line)).toMatchObject({ level: "error", alarm: "CHECK_DIFFERS", token: "0xabc", msg: "alarm" });
  });

  it("reach the webhook with every fact, in the fields that Slack and Discord read", async () => {
    const { url, got } = await webhook();
    const { log, warnings } = lines();
    new Alarms("production", log, url).raise("ENGINES_DISAGREE", { quote: "ETH", a: "0x1", b: "OVERFLOW" });
    await vi.waitFor(() => expect(got).toHaveLength(1));
    const text = "[critical] ENGINES_DISAGREE in production. quote: ETH, a: 0x1, b: OVERFLOW";
    expect(got).toEqual([{ method: "POST", type: "application/json", body: { text, content: text } }]);
    expect(warnings).toEqual([]);
  });

  it("fit into a message, however long their facts are", async () => {
    const { url, got } = await webhook();
    new Alarms("production", lines().log, url).raise("BACKUP_FAILED", { message: "x".repeat(100_000) });
    await vi.waitFor(() => expect(got).toHaveLength(1));
    // Discord refuses more than 2,000 characters.
    expect(got[0]?.body.content.length).toBeLessThanOrEqual(2_000);
    expect(got[0]?.body.content).toMatch(/^\[medium\] BACKUP_FAILED in production\. message: xxx/);
  });

  it("are sent once in 15 minutes, each name for itself, but always logged and counted", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2027-01-10T12:00:00Z") });
    const { url, names } = await webhook();
    const { errors, log } = lines();
    const alarms = new Alarms("production", log, url);
    /** What arrived, once everything that was sent had the time to arrive. */
    const arrived = async () => {
      await sleep(300);
      return names();
    };
    for (let i = 0; i < 5; i++) alarms.raise("CHECK_DIFFERS", { i });
    expect(await arrived()).toEqual(["CHECK_DIFFERS"]);
    // Trouble of another kind isn't held back.
    alarms.raise("INDEXER_LAG", {});
    expect(await arrived()).toEqual(["CHECK_DIFFERS", "INDEXER_LAG"]);

    vi.setSystemTime(new Date("2027-01-10T12:14:59Z"));
    alarms.raise("CHECK_DIFFERS", {});
    expect(await arrived()).toEqual(["CHECK_DIFFERS", "INDEXER_LAG"]);
    vi.setSystemTime(new Date("2027-01-10T12:15:01Z"));
    alarms.raise("CHECK_DIFFERS", {});
    alarms.raise("CHECK_DIFFERS", {});
    expect(await arrived()).toEqual(["CHECK_DIFFERS", "CHECK_DIFFERS", "INDEXER_LAG"]);

    expect(alarms.raised.CHECK_DIFFERS?.times).toBe(8);
    expect(errors).toHaveLength(9);
  });

  it("only leave a warning if the webhook refuses them, breaks off or isn't there", async () => {
    const refusing = await webhook((response) => void response.writeHead(500).end("no"));
    const breaking = await webhook((response) => void response.destroy());
    // Nothing listens on this port any more.
    const gone = await webhook();
    closing.pop()?.();
    for (const [url, warning] of [
      [refusing.url, { status: 500 }],
      [breaking.url, { err: expect.any(Error) }],
      [gone.url, { err: expect.any(Error) }],
      ["not a URL", { err: expect.any(Error) }],
    ] as const) {
      const { log, errors, warnings } = lines();
      const alarms = new Alarms("production", log, url);
      expect(() => alarms.raise("LOCK_DRIFT", {}), url).not.toThrow();
      await vi.waitFor(() => expect(warnings, url).toEqual([warning]));
      expect(alarms.raised.LOCK_DRIFT?.times).toBe(1);
      expect(errors).toHaveLength(1);
    }
  });

  it("don't wait for a webhook that never answers, and give up on it", async () => {
    const silent = await webhook(() => {});
    const { log, warnings } = lines();
    const started = performance.now();
    new Alarms("production", log, silent.url).raise("LOCK_DRIFT", {});
    expect(performance.now() - started).toBeLessThan(1_000);
    await vi.waitFor(() => expect(warnings).toEqual([{ err: expect.objectContaining({ name: "TimeoutError" }) }]), {
      timeout: 15_000,
    });
  });
});
