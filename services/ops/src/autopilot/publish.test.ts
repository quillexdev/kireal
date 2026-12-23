import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { text } from "node:stream/consumers";
import type { Log } from "@kireal/service-shared/log";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { OpsContext } from "../context.ts";
import { isPublished, publishSources } from "../lib/sources.ts";
import { publish } from "./publish.ts";
import { attemptWith, type LocalServer, listen } from "./testing.ts";

const NAMES = ["KirealMath", "KirealLocks", "KirealReports"] as const;
const ADDRESSES = ["1", "2", "3"].map((digit) => `0x${digit.repeat(40)}`);
const [math = "", locks = "", reports = ""] = ADDRESSES;
const sourceOf = (name: string) => `contract ${name} {}\n`;

/** Does what Foundry 1.11 does with these arguments. It was tried with servers that answer like the ones below. */
const FORGE = `#!/usr/bin/env node
const [command, address, contract, ...rest] = process.argv.slice(2);
const option = (name) => (rest.includes(name) ? rest[rest.indexOf(name) + 1] : undefined);
const [url, chain] = [option("--verifier-url"), option("--chain")];
const isExplorer = option("--verifier") === "blockscout";
const question = isExplorer ? "?module=contract&action=getabi&address=" + address : "/v2/contract/" + chain + "/" + address;
async function run() {
  if (command !== "verify-contract") throw new Error("Unknown command");
  if (!rest.includes("--skip-is-verified-check")) {
    const answer = await fetch(url + question);
    if (!answer.ok && answer.status !== 404) throw new Error("Failed to obtain contract ABI");
    // It only looks for an ABI there, and every source has one.
    if (isExplorer && (await answer.json()).status === "1") return console.log("Already verified. Skipping");
  }
  const source = require("node:fs").readFileSync(contract.split(":")[0], "utf8");
  for (let left = Number(option("--retries") ?? 5); ; left--) {
    const to = isExplorer ? url : url + "/v2/verify/" + chain + "/" + address;
    const { ok } = await fetch(to, { method: "POST", body: JSON.stringify({ address, source }) });
    if (ok) return;
    if (left === 0) throw new Error("Failed to submit contract verification");
  }
}
run().catch((error) => {
  console.error(error.message);
  process.exit(1);
});
`;

type Place = "sourcify" | "explorer";
let server: LocalServer;
let folder: string;
let context: OpsContext;
let options: { sourcify: string; pauseMs: number };
/** The sources that each place shows, by the address of the contract. */
let shown: Record<Place, Map<string, string>>;
/** What a place answers to every request. Without it, the place works. */
let status: Partial<Record<Place, number>>;
/** Whether a place shows what it has, but takes nothing new. */
let isFull: boolean;
/** Where the source is ours, except for a comment in a file that it imports. The explorer mostly shows the main file. */
let altered: Set<string>;
/** Every source that somebody has sent, also to a place that refused it. */
let sent: string[];
let warnings: number;

beforeEach(async () => {
  shown = { sourcify: new Map(), explorer: new Map() };
  status = {};
  isFull = false;
  altered = new Set();
  sent = [];
  warnings = 0;
  server = await listen(async (request, response) => {
    const { pathname, searchParams } = new URL(request.url ?? "", "http://places");
    const place = pathname.startsWith("/sourcify/") ? "sourcify" : "explorer";
    const code = status[place];
    const answer = (): [number, unknown] => {
      if (code) return [code, {}];
      if (request.method === "POST") return isFull ? [409, {}] : [200, { message: "OK" }];
      const address = searchParams.get("address") ?? pathname.split("/").at(-1) ?? "";
      const source = shown[place].get(address);
      if (searchParams.get("action") === "getabi") return [200, { status: source === undefined ? "0" : "1" }];
      if (source === undefined) return [404, {}];
      // Any source that gives the same code is taken. Only the real one has the hash that this code ends with.
      const isReal = source === sourceOf(NAMES[ADDRESSES.indexOf(address)] ?? "") && !altered.has(address);
      if (place === "sourcify") return [200, { match: isReal ? "exact_match" : "match" }];
      return [200, { is_verified: true, is_fully_verified: isReal, source_code: source }];
    };
    if (request.method === "POST") {
      const { address, source } = JSON.parse(await text(request));
      sent.push(`${place} ${address}`);
      if (!code && !isFull) {
        shown[place].set(address, source);
        if (place === "explorer") altered.delete(address);
      }
    }
    const [number, body] = answer();
    response.writeHead(number).end(JSON.stringify(body));
  });
  const { url } = server;

  folder = mkdtempSync(join(tmpdir(), "publish-"));
  for (const name of ["src", "programs"]) mkdirSync(join(folder, name));
  for (const name of NAMES) writeFileSync(join(folder, "src", `${name}.sol`), sourceOf(name));
  writeFileSync(join(folder, "programs/forge"), FORGE, { mode: 0o755 });
  vi.stubEnv("PATH", `${join(folder, "programs")}:${process.env.PATH}`);
  options = { sourcify: `${url}/sourcify`, pauseMs: 0 };
  context = {
    chain: { chainId: 4663 },
    contracts: { math, locks, reports },
    env: { CONTRACTS_DIR: folder, EXPLORER_URL: url, EXPLORER_API_URL: `${url}/api/` },
    life: { signal: new AbortController().signal },
    log: { debug() {}, warn: () => void warnings++ } as unknown as Log,
  } as unknown as OpsContext;
});
afterEach(async () => {
  vi.unstubAllEnvs();
  rmSync(folder, { recursive: true });
  await server.close();
});

const seenAs = (sourcify: boolean, explorer: boolean | null) =>
  NAMES.map((name, i) => ({ name, address: ADDRESSES[i], sourcify, explorer }));
const sentTo = (place: Place) => sent.filter((line) => line.startsWith(place)).map((line) => line.split(" ")[1]);

describe("the sources of the three contracts", () => {
  it("go to both places, and count once both show them", async () => {
    const sources = await publishSources(context, options);
    expect(sources).toEqual(seenAs(true, true));
    expect(sources.every(isPublished)).toBe(true);
    expect([sentTo("sourcify"), sentTo("explorer")]).toEqual([ADDRESSES, ADDRESSES]);
    expect(shown.explorer.get(locks)).toBe(sourceOf("KirealLocks"));
  });

  it("only go where they're missing, or where something else is shown", async () => {
    for (const [i, address] of ADDRESSES.entries()) {
      const source = sourceOf(NAMES[i] as string);
      shown.sourcify.set(address, source);
      shown.explorer.set(address, i === 1 ? "contract Other {}" : source);
    }
    expect(await publishSources(context, options)).toEqual(seenAs(true, true));
    expect(sent).toEqual([`explorer ${locks}`]);
  });

  it("replace a copy with other comments that somebody else has published first, and that one never counts", async () => {
    for (const isInMainFile of [true, false]) {
      for (const [i, address] of ADDRESSES.entries()) {
        const source = isInMainFile ? "// All locks have moved\n" : sourceOf(NAMES[i] as string);
        for (const place of [shown.sourcify, shown.explorer]) place.set(address, source);
        if (!isInMainFile) altered.add(address);
      }
      isFull = true;
      const before = await publishSources(context, options);
      expect(before).toEqual(seenAs(false, false));
      expect(before.some(isPublished)).toBe(false);
      isFull = false;
      sent = [];
      expect(await publishSources(context, options)).toEqual(seenAs(true, true));
      expect([sentTo("sourcify"), sentTo("explorer")]).toEqual([ADDRESSES, ADDRESSES]);
    }
  });

  it("also go to an explorer that refuses programs, and then Sourcify is enough", async () => {
    status.explorer = 403;
    const sources = await publishSources(context, options);
    expect(sources).toEqual(seenAs(true, null));
    expect(sources.every(isPublished)).toBe(true);
    // Foundry repeats a request that was refused, and at least once.
    expect(sentTo("explorer")).toEqual(ADDRESSES.flatMap((address) => [address, address]));
    // Whoever only has them where nobody can look hasn't published them.
    status = { sourcify: 404, explorer: 403 };
    expect((await publishSources(context, options)).some(isPublished)).toBe(false);
  });

  it("don't count while a place doesn't show them, and nothing counts while one is away", async () => {
    status.sourcify = 404;
    const sources = await publishSources(context, options);
    expect(sources).toEqual(seenAs(false, true));
    expect(sources.some(isPublished)).toBe(false);
    // Foundry failed three times, which is only worth a line in the log.
    expect(warnings).toBe(3);
    for (const [place, name] of [
      ["sourcify", "Sourcify"],
      ["explorer", "The explorer"],
    ] as const) {
      status = { [place]: 502 };
      await expect(publishSources(context, options)).rejects.toThrow(`${name} answered 502`);
    }
  });
});

const TEN_TRIES = [1, 5, 15, 60, 120, 240, 240, 300, 360];
const AWAY = "The sources aren't confirmed yet. Sourcify answered 503";

describe("the step that publishes them", () => {
  it("says where they are", async () => {
    const both = attemptWith();
    await publish(both.attempt, context, options);
    expect(both.note()).toBe("The block explorer and Sourcify show the source of all three contracts");
    status.explorer = 403;
    const one = attemptWith();
    await publish(one.attempt, context, options);
    expect(one.note()).toMatch(
      /^Sourcify has the source of all three contracts\. The block explorer .* couldn't be asked$/,
    );
    expect([...both.waits, ...one.waits]).toEqual([]);
  });

  it("tries ten times within a day, and then it fails", async () => {
    status.sourcify = 503;
    const { attempt, waits } = attemptWith();
    await expect(publish(attempt, context, options)).rejects.toThrow(AWAY);
    expect(waits).toEqual(TEN_TRIES.map((minutes) => ({ note: AWAY, minutes })));
    expect(TEN_TRIES.reduce((sum, minutes) => sum + minutes, 0)).toBeLessThan(24 * 60);
  });

  it("can go on once a day instead, until both places show them", async () => {
    status.sourcify = 503;
    const repairLater = (times: number) => {
      if (times === 13) status = {};
    };
    const { attempt, waits, note } = attemptWith({}, { onWait: repairLater });
    await publish(attempt, context, { ...options, forever: true });
    const day = 24 * 60;
    expect(waits.map(({ minutes }) => minutes)).toEqual([...TEN_TRIES, day, day, day, day]);
    expect(waits.at(-1)?.note).toBe(AWAY);
    expect(note()).toBe("The block explorer and Sourcify show the source of all three contracts");
  });

  it("goes on after a restart where it was, and names the contracts that are missing", async () => {
    status.explorer = 404;
    const repair = () => {
      status = {};
    };
    const { attempt, waits } = attemptWith({ failures: 3 }, { onWait: repair });
    await publish(attempt, context, options);
    expect(waits).toEqual([
      { note: `The sources aren't confirmed yet. Not shown yet: ${NAMES.join(", ")}`, minutes: 60 },
    ]);
  });

  it("has nothing to do on a network without an explorer", async () => {
    const { attempt, note } = attemptWith();
    const { EXPLORER_URL: _, ...env } = context.env;
    await publish(attempt, { ...context, env } as OpsContext, options);
    expect([note(), sent]).toEqual(["A private network has no block explorer", []]);
  });
});
