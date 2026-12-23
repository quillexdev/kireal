import { once } from "node:events";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { settings } from "@kireal/db";
import { createTestDatabase, type TestDatabase } from "@kireal/db/testing";
import { scrub } from "@kireal/service-shared/log";
import { afterEach, beforeEach, describe, expect, inject, it, vi } from "vitest";
import type { Evidence } from "../autopilot/gate.ts";
import { type TestContext, testContext } from "../jobs/testing.ts";
import { gateEvidence } from "./gate-evidence.ts";

const HERE = "c".repeat(40);
/** The commit that has the file. */
const OURS = "1".repeat(40);
const REPOSITORY = "https://raw.githubusercontent.com/quillexdev/kireal";
const at = (commit: string, path = "reports/run-1/evidence.json") => `${REPOSITORY}/${commit}/${path}`;

const time = { startedAt: "2027-01-10T12:00:00.000Z", finishedAt: "2027-01-10T14:00:00.000Z" };
const runs = (times: number, commit = HERE) =>
  Array.from({ length: times }, (_, i) => ({ id: i + 1, commit, ...time }));
const proved = { passed: true, detail: "Seen" };
const EVIDENCE: Evidence = {
  commit: HERE,
  items: {
    rehearsal: { ...proved, runs: runs(3) },
    live: { ...proved, runs: runs(1) },
    contracts: proved,
    review: proved,
    backup: { ...proved, runs: runs(2) },
  },
};

let database: TestDatabase;
let test: TestContext;
let server: Server;
interface Answer {
  readonly status?: number;
  readonly location?: string;
  readonly body?: string;
  /** The connection ends before all of it has arrived. */
  readonly breaks?: boolean;
}
/** What GitHub answers, by address. */
let answers: Map<string, Answer>;
let asked: string[];
beforeEach(async () => {
  asked = [];
  answers = new Map();
  publish(EVIDENCE);
  server = createServer((request, response) => {
    const url = `https://${request.headers["x-host"]}${request.url}`;
    asked.push(url);
    const answer: Answer = answers.get(url) ?? { status: 404, body: "404: Not Found" };
    const { status = 200, location, body = "", breaks = false } = answer;
    response.writeHead(status, location ? { location } : {});
    if (breaks) response.write(body, () => response.destroy());
    else response.end(body);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address() as AddressInfo;
  const real = fetch;
  vi.stubGlobal("fetch", (url: string, init: RequestInit) => {
    const { host, pathname, search } = new URL(url);
    return real(`http://127.0.0.1:${port}${pathname}${search}`, { ...init, headers: { "x-host": host } });
  });
  database = await createTestDatabase(inject("databaseUrl"));
  test = testContext(database);
});
afterEach(async () => {
  vi.unstubAllGlobals();
  test.close();
  await database.close();
  server.closeAllConnections();
  server.close();
});

const stored = async () => (await database.db.select().from(settings)).map(({ key, value }) => ({ key, value }));
/** Pushes the file to the main branch. */
function publish(evidence: unknown): void {
  const body = typeof evidence === "string" ? evidence : JSON.stringify(evidence, null, 2);
  for (const commit of [OURS, "refs/heads/main"]) answers.set(at(commit), { body });
}

describe("evidence", () => {
  it("comes from a commit of Kireal's own repository, and is kept", async () => {
    expect(await gateEvidence(test.context, [at(OURS)])).toEqual({ passed: true, summary: EVIDENCE });
    expect(await stored()).toEqual([{ key: "gate_evidence", value: EVIDENCE }]);
  });

  it("is kept too when something isn't proved yet", async () => {
    const items = { ...EVIDENCE.items, live: { passed: false, detail: "Not yet" } };
    publish({ ...EVIDENCE, items });
    expect((await gateEvidence(test.context, [at(OURS)])).passed).toBe(false);
    expect(await stored()).toEqual([{ key: "gate_evidence", value: { ...EVIDENCE, items } }]);
  });

  it("isn't read from anywhere else", async () => {
    const elsewhere = [
      "",
      at("main"),
      at("refs/heads/main"),
      at(OURS.slice(1)),
      at(OURS, "docs/evidence.json"),
      at(OURS, "reports/../../../../somebody/else/evidence.json"),
      at(OURS, "reports/%2e%2e/evidence.json"),
      at(OURS, "reports/evidence.json?token=1"),
      at(OURS).replace("https:", "http:"),
      at(OURS).replace("quillexdev", "somebody"),
      at(OURS).replace("raw.githubusercontent.com", "raw.githubusercontent.com.example"),
      at(OURS).replace("raw.githubusercontent.com", "rawXgithubusercontent.com"),
      at(OURS).replace("https://", "https://raw.githubusercontent.com@example/"),
      ` ${at(OURS)}`,
      `${at(OURS)}\n`,
    ];
    for (const url of elsewhere) {
      const error: Error = await gateEvidence(test.context, [url]).then(
        () => new Error("It was read"),
        (error) => error,
      );
      // People read this in the log, which removes the path of every URL.
      const message = scrub(error.message);
      expect(message, url).toContain("Usage: gate-evidence <url>");
      expect(message, url).toContain("raw.githubusercontent.com/quillexdev/kireal/<commit>/reports/<file>.json");
    }
    expect(asked).toEqual([]);
  });

  it("isn't taken from a fork, although GitHub gives that out under Kireal's address", async () => {
    const fork = "2".repeat(40);
    answers.set(at(fork), { body: JSON.stringify(EVIDENCE) });
    publish({ ...EVIDENCE, items: { ...EVIDENCE.items, live: { passed: false, detail: "Not yet" } } });
    await expect(gateEvidence(test.context, [at(fork)])).rejects.toThrow("main doesn't have exactly this file");
    answers.delete(at("refs/heads/main"));
    await expect(gateEvidence(test.context, [at(fork)])).rejects.toThrow("main doesn't have exactly this file");
    await expect(gateEvidence(test.context, [at("3".repeat(40))])).rejects.toThrow("GitHub has no such commit");
    expect(await stored()).toEqual([]);
  });

  it("isn't taken from wherever a redirect leads", async () => {
    const elsewhere = `${REPOSITORY}/elsewhere`;
    answers.set(elsewhere, { body: JSON.stringify(EVIDENCE) });
    for (const commit of [OURS, "refs/heads/main"]) {
      publish(EVIDENCE);
      answers.set(at(commit), { status: 302, location: new URL(elsewhere).pathname });
      await expect(gateEvidence(test.context, [at(OURS)])).rejects.toThrow("somewhere else");
    }
    expect(asked).not.toContain(elsewhere);
    expect(await stored()).toEqual([]);
  });

  it("isn't replaced while GitHub is in trouble", async () => {
    await gateEvidence(test.context, [at(OURS)]);
    answers.set(at("refs/heads/main"), { status: 429 });
    await expect(gateEvidence(test.context, [at(OURS)])).rejects.toThrow("GitHub answered 429. Try again later");
    answers.set(at("refs/heads/main"), { body: JSON.stringify(EVIDENCE), breaks: true });
    await expect(gateEvidence(test.context, [at(OURS)])).rejects.toThrow("GitHub doesn't answer");
    expect(await stored()).toEqual([{ key: "gate_evidence", value: EVIDENCE }]);
  });

  it("isn't kept if something is wrong with the file, and the message says what", async () => {
    const { items } = EVIDENCE;
    const other = "d".repeat(40);
    const files: Record<string, unknown> = {
      "This is about dddd": { ...EVIDENCE, commit: other },
      "It isn't even JSON": "<!doctype html>",
      "This isn't a file with evidence. items.live": { ...EVIDENCE, items: { ...items, live: undefined } },
      '"rehearsal" doesn\'t name the runs': {
        ...EVIDENCE,
        items: { ...items, rehearsal: { ...proved, runs: runs(2) } },
      },
      '"live" doesn\'t name the runs': { ...EVIDENCE, items: { ...items, live: proved } },
      "Run 1 was about another version": {
        ...EVIDENCE,
        items: { ...items, backup: { ...proved, runs: runs(2, other) } },
      },
    };
    for (const [message, file] of Object.entries(files)) {
      publish(file);
      await expect(gateEvidence(test.context, [at(OURS)]), message).rejects.toThrow(message);
    }
    expect(await stored()).toEqual([]);
  });
});
