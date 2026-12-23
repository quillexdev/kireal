// What the tests of the API share: an app on a test database and a chain in memory, requests whose answers are compared
// with the schemas, and rows like those that the reporter and the indexer write.
import { readFileSync } from "node:fs";
import { gzipSync } from "node:zlib";
import type { OpenAPIHono } from "@hono/zod-openapi";
import { ETH, erc20Abi, MAINNET, v3FactoryAbi } from "@kireal/chain";
import { contract, FakeChain } from "@kireal/chain/testing";
import type { Database, locks, reports } from "@kireal/db";
import { type Address, type ApiCode, type Hex, keccak256 } from "@kireal/engine";
import type { Log } from "@kireal/service-shared/log";
import type { ReportMeta, StoredLeg } from "@kireal/service-shared/report";
import { SIGNATURE_HEADER, sign } from "@kireal/service-shared/signature";
import { expect, vi } from "vitest";
import type { z } from "zod";
import { createApp } from "./app.ts";
import type { AppContext, AppEnv } from "./context.ts";
import { headReader } from "./head.ts";
import { errorSchema } from "./schemas.ts";
import { settingsReader } from "./settings.ts";
import { tokenReader } from "./tokens.ts";

export const SECRET = "s".repeat(32);
export const WEB = "https://web.example";
export const WETH = MAINNET.uniswap.weth;
export const USDG = MAINNET.uniswap.usdg as Address;
/** The time of the chain in memory. */
export const NOW = 1_800_000_000;

export const address = (n: number) => `0x${n.toString(16).padStart(40, "0")}` as Address;
export const hash = (n: number) => `0x${n.toString(16).padStart(64, "0")}` as Hex;
export const upper = (hex: string) => `0x${hex.slice(2).toUpperCase()}`;

export type App = OpenAPIHono<AppEnv>;
export interface LogLine {
  readonly level: "info" | "warn" | "error";
  readonly fields: Readonly<Record<string, unknown>>;
  readonly text: string;
}
export interface TestApi {
  readonly app: App;
  readonly chain: FakeChain;
  /** What the API has written into its log. */
  readonly logged: LogLine[];
}

/** An API on a chain without any pool. Its memory is empty, and settings count at once. */
export function testApi(db: Database, changes: Partial<AppContext> = {}): TestApi {
  const chain = new FakeChain();
  chain.contracts.set(
    MAINNET.uniswap.v3Factory,
    contract(v3FactoryAbi, { feeAmountTickSpacing: () => 60, getPool: () => ETH }),
  );
  const logged: LogLine[] = [];
  const write = (level: LogLine["level"]) => (fields: LogLine["fields"], text: string) =>
    void logged.push({ level, fields, text });
  const { client } = chain;
  const { env = "staging", chain: config = MAINNET, head = headReader(client, async () => null) } = changes;
  const app = createApp({
    env,
    commit: "a".repeat(40),
    publicUrl: "https://api.example",
    webOrigin: WEB,
    secret: SECRET,
    reportsPerDay: 1_000,
    bytesPerDay: 10 ** 12,
    databaseLimit: 10 ** 12,
    chain: config,
    contracts: { math: address(1), locks: address(2), reports: address(3) },
    explorerUrl: "https://explorer.example",
    db,
    client,
    head,
    queue: {
      running: () => Promise.reject(new Error("This test has no queue")),
      request: () => Promise.reject(new Error("This test has no queue")),
      find: async () => null,
    },
    tokens: tokenReader({ db, client, head, chain: config }),
    explorer: null,
    watch: { ready: true },
    settings: settingsReader(db, env, 0),
    needs: { database: () => true, rpc: () => true },
    log: { info: write("info"), warn: write("warn"), error: write("error") } as unknown as Log,
    ...changes,
  });
  return { app, chain, logged };
}

/**
 * Stops the clock, and gives what moves it on by some seconds. Timers aren't affected. An API only follows this clock if
 * it's made afterwards.
 */
export function stopClock(): (seconds: number) => void {
  vi.useFakeTimers({ toFake: ["Date"], now: Date.now() });
  return (seconds) => void vi.setSystemTime(Date.now() + seconds * 1000);
}

export interface Sent {
  readonly method?: string;
  readonly headers?: Readonly<Record<string, string>>;
  readonly body?: string;
}
let visitors = 0;
/** Each request comes from somebody else, unless it says who is asking. So only the tests about limits meet them. */
export async function send(app: App, path: string, { headers, ...init }: Sent = {}): Promise<Response> {
  visitors++;
  const visitor = `10.${visitors >> 16}.${(visitors >> 8) & 255}.${visitors & 255}`;
  return app.request(path, { ...init, headers: { "X-Real-IP": visitor, ...headers } });
}
/** The header with which Kireal's own services sign a request. */
export const signed = (method: string, path: string, now?: number) => ({
  [SIGNATURE_HEADER]: sign(SECRET, method, path, now),
});

/** Asks for a report, as the website does. */
export const askFor = (app: App, token: string, quote: string, headers: Sent["headers"] = {}) =>
  send(app, `/v1/tokens/${token}/reports`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify({ quote }),
  });

/** A schema drops the fields that it doesn't know. If nothing is missing afterwards, the answer has none of those. */
export function exactly<S extends z.ZodType>(schema: S, body: unknown): z.output<S> {
  const known = schema.parse(body);
  expect(body).toEqual(known);
  return known;
}
/** The body of a successful answer, which has to have exactly this shape. */
export async function read<S extends z.ZodType>(app: App, path: string, schema: S, sent?: Sent): Promise<z.output<S>> {
  const response = await send(app, path, sent);
  const body: unknown = await response.json();
  expect([response.status, body]).toEqual([200, expect.anything()]);
  return exactly(schema, body);
}
export interface Refusal {
  readonly status: number;
  readonly code: ApiCode;
  readonly message: string;
}
/** What an answer that has to be an error says. */
export async function refusal(answer: Response | Promise<Response>): Promise<Refusal> {
  const response = await answer;
  const { code, message, requestId } = exactly(errorSchema, await response.json()).error;
  expect(requestId).toBe(response.headers.get("X-Request-Id"));
  expect(response.headers.get("Cache-Control")).toBe("no-store");
  return { status: response.status, code, message };
}
export const BAD_REQUEST: Refusal = { status: 400, code: "BAD_REQUEST", message: "That request isn't valid." };

export const VECTORS = ["S1", "S2", "S3", "S4", "S5", "S6", "S7"] as const;
export type VectorName = (typeof VECTORS)[number];
const place = (name: string) => new URL(`../../../engine/vectors/${name}`, import.meta.url);
/** The bytes of a real snapshot or result. */
export const vector = (name: string) => new Uint8Array(readFileSync(place(name)));
export const HASHES = JSON.parse(readFileSync(place("hashes.json"), "utf8")) as Readonly<Record<VectorName, Hex>>;
/** The token of all these reports. */
export const TOKEN = `0x${"7".repeat(40)}` as Address;
/** The values of each line that begins with `word`. They're read here without the engine. */
export function linesOf(name: string): (word: string) => string[][] {
  const rows = new TextDecoder().decode(vector(name)).trimEnd().split("\n");
  return (word) => rows.map((row) => row.split(",")).flatMap(([first, ...values]) => (first === word ? [values] : []));
}

export const META: ReportMeta = {
  symbol: "SEVEN",
  name: "Seven",
  decimals: 18,
  blockHash: hash(0xb10c),
  sources: 2,
  v4Pools: [],
  skipped: [],
  skippedCounts: {},
  v2: null,
  lockedUntil: null,
  indexPercent: 100,
  engines: { a: "1.0.0", b: "1.0.0", level: "rust" },
  requests: 40,
  ms: { reading: 3_000, computing: 100, checking: 900, total: 4_000 },
};
type ReportRow = typeof reports.$inferInsert;
type ReportChanges = Partial<Omit<ReportRow, "meta" | "checks">> & {
  readonly meta?: Partial<ReportMeta>;
  readonly checks?: readonly StoredLeg[];
};
/** A report whose files are a vector, stored as in services/reporter/src/store.ts. */
export function vectorRow(name: VectorName, { meta, ...changes }: ReportChanges = {}): ReportRow {
  const [snapshot, result] = [vector(`${name}.snapshot`), vector(`${name}.result`)];
  const line = linesOf(`${name}.result`);
  const [, source, out] = line("b").at(-1) as [string, string, string];
  return {
    hash: HASHES[name],
    token: TOKEN,
    quote: "ETH",
    blockNumber: 123_456n,
    blockTime: 1_767_225_600,
    snapshotHash: keccak256(snapshot),
    snapshotGzip: gzipSync(snapshot),
    resultGzip: gzipSync(result),
    rawBytes: snapshot.length + result.length,
    sellable: BigInt(line("sellable")[0]?.[0] ?? ""),
    face: BigInt(line("face")[0]?.[0] ?? ""),
    exitFull: BigInt(out),
    exitFullKnown: source !== "none",
    chainCheck: "match",
    checks: [],
    meta: { ...META, ...meta },
    ...changes,
  };
}
/** A report for tests that only look at lists. Nobody can read its files. */
export function reportRow(n: number, { meta, ...changes }: ReportChanges = {}): ReportRow {
  return {
    hash: hash(n),
    token: TOKEN,
    quote: "ETH",
    blockNumber: BigInt(n),
    blockTime: NOW + n,
    snapshotHash: hash(n),
    snapshotGzip: new Uint8Array(),
    resultGzip: new Uint8Array(),
    rawBytes: 0,
    sellable: 1_000n,
    face: 100n,
    exitFull: 50n,
    exitFullKnown: true,
    chainCheck: "match",
    checks: [],
    meta: { ...META, ...meta },
    ...changes,
  };
}

type LockRow = typeof locks.$inferInsert;
/** A lock that starts now and vests during a day, without a cliff. */
export function lockRow(id: number, changes: Partial<LockRow> = {}): LockRow {
  const { startAt = NOW } = changes;
  return {
    id: BigInt(id),
    token: TOKEN,
    creator: address(0xc),
    beneficiary: address(0xb),
    total: 1_000n,
    startAt,
    cliffAt: startAt,
    duration: 86_400,
    transferable: false,
    createdTx: hash(id),
    createdBlock: BigInt(id),
    createdAt: new Date(NOW * 1000),
    ...changes,
  };
}

/** A token's contract, for the chain in memory. */
export const erc20 = (symbol: string, name: string, decimals = 18) =>
  contract(erc20Abi, {
    symbol: () => symbol,
    name: () => name,
    decimals: () => decimals,
    totalSupply: () => 10n ** 24n,
  });
