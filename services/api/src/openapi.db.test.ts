import { readFileSync } from "node:fs";
import { erc20Abi, MAINNET } from "@kireal/chain";
import { contract, nodeError } from "@kireal/chain/testing";
import { anchors, chainCursors, heartbeats, lockEvents, locks, reports, settings, tokens } from "@kireal/db";
import { createTestDatabase, type TestDatabase } from "@kireal/db/testing";
import { VERSION } from "@kireal/service-shared/version";
import { afterAll, beforeAll, describe, expect, inject, it } from "vitest";
import { z } from "zod";
import type { AppContext } from "./context.ts";
import type { QueuedReport } from "./queue.ts";
import {
  type App,
  address,
  HASHES,
  hash,
  lockRow,
  NOW,
  type Sent,
  send,
  signed,
  TOKEN,
  testApi,
  USDG,
  vectorRow,
} from "./testing.ts";

let database: TestDatabase;
beforeAll(async () => {
  database = await createTestDatabase(inject("databaseUrl"));
});
afterAll(() => database.close());

const JOB = "0190a0b0-0000-7000-8000-000000000001";
const waiting: QueuedReport = { id: JOB, state: "waiting", outcome: null };
const queue = { request: async () => JOB, find: async (id: string) => (id === JOB ? waiting : null) };
const api = (changes: Partial<AppContext> = {}) => testApi(database.db, { queue, ...changes });

// The parts of OpenAPI 3.1 that a document about this API needs. Anything else in it would be a mistake.
const jsonSchema = z.record(z.string(), z.unknown());
const content = z.partialRecord(z.enum(["application/json", "text/plain"]), z.strictObject({ schema: jsonSchema }));
const operation = z.strictObject({
  summary: z.string().min(1),
  description: z.string().min(1).optional(),
  parameters: z
    .array(
      z.strictObject({
        name: z.string().min(1),
        in: z.enum(["path", "query"]),
        required: z.boolean().default(false),
        description: z.string().min(1).optional(),
        schema: jsonSchema,
      }),
    )
    .default([]),
  requestBody: z.strictObject({ required: z.boolean(), content }).optional(),
  responses: z.record(z.string().regex(/^[2-5]\d\d$/), z.strictObject({ description: z.string().min(1), content })),
});
const documentSchema = z.strictObject({
  openapi: z.literal("3.1.0"),
  info: z.strictObject({ title: z.string().min(1), version: z.string().min(1), description: z.string().min(1) }),
  servers: z.tuple([z.strictObject({ url: z.url() })]),
  paths: z.record(z.string().startsWith("/v1/"), z.partialRecord(z.enum(["get", "post"]), operation)),
  components: z.strictObject({
    schemas: z.record(z.string().regex(/^[\w.-]+$/), jsonSchema),
    parameters: z.strictObject({}),
  }),
  webhooks: z.strictObject({}),
});
type Document = z.output<typeof documentSchema>;
type Method = "get" | "post";

const documentOf = async (app: App): Promise<Document> =>
  documentSchema.parse(await (await send(app, "/v1/openapi.json")).json());
const operationsOf = ({ paths }: Document) =>
  Object.entries(paths).flatMap(([path, methods]) =>
    Object.entries(methods).map(([method, operation]) => ({
      name: `${method.toUpperCase()} ${path}`,
      path,
      operation,
    })),
  );
const namesOf = (doc: Document) => operationsOf(doc).map(({ name }) => name);
/** Every object anywhere inside of a value. */
function objectsIn(value: unknown): Record<string, unknown>[] {
  if (typeof value !== "object" || value === null) return [];
  const inside = Object.values(value).flatMap(objectsIn);
  return Array.isArray(value) ? inside : [value as Record<string, unknown>, ...inside];
}
/** What a client that was made from this document takes for an answer. */
function reader({ components }: Document, schema: object): z.ZodType {
  const standalone = JSON.stringify({ ...schema, $defs: components.schemas });
  return z.fromJSONSchema(JSON.parse(standalone.replaceAll("#/components/schemas/", "#/$defs/")));
}

describe("the API's description of itself", () => {
  it("is a valid document", async () => {
    const { app } = api();
    const doc = await documentOf(app);
    expect(doc.info).toMatchObject({ title: "Kireal API", version: VERSION });
    expect(doc.servers).toEqual([{ url: "https://api.example" }]);

    // Two paths that only differ in the name of a parameter are the same.
    const names = namesOf(doc).map((name) => name.replaceAll(/\{\w+\}/g, "{}"));
    expect(names.length).toBeGreaterThan(10);
    expect(new Set(names).size).toBe(names.length);

    for (const { name, path, operation } of operationsOf(doc)) {
      const declared = operation.parameters.map((parameter) => `${parameter.in} ${parameter.name}`);
      expect(new Set(declared).size, name).toBe(declared.length);
      const inPath = operation.parameters.filter((parameter) => parameter.in === "path");
      expect(inPath.map((parameter) => parameter.name).toSorted(), name).toEqual(
        [...path.matchAll(/\{(\w+)\}/g)].map(([, parameter]) => parameter).toSorted(),
      );
      expect(
        inPath.every(({ required }) => required),
        name,
      ).toBe(true);
      const good = Object.keys(operation.responses).filter((status) => status.startsWith("2"));
      expect(good, name).toEqual(name.startsWith("POST") ? ["200", "202"] : ["200"]);
      expect(operation.requestBody !== undefined, name).toBe(name.startsWith("POST"));
      const bodies = [operation.requestBody, ...Object.values(operation.responses)];
      expect(
        bodies.every((body) => !body || Object.keys(body.content).length === 1),
        name,
      ).toBe(true);
    }
  });

  it("has schemas that a program can use", async () => {
    const doc = await documentOf(api().app);
    const known = Object.keys(doc.components.schemas).map((name) => `#/components/schemas/${name}`);
    const refs = objectsIn(doc).flatMap(({ $ref }) => ($ref === undefined ? [] : [$ref]));
    // Every reference leads somewhere, and no schema is left over.
    expect(new Set(refs)).toEqual(new Set(known));

    for (const schema of Object.values(doc.components.schemas)) expect(() => reader(doc, schema)).not.toThrow();
    const withExample = objectsIn(doc).filter((schema) => "example" in schema && typeof schema.type !== "object");
    expect(withExample.length).toBeGreaterThan(50);
    for (const schema of withExample) {
      expect(reader(doc, schema).safeParse(schema.example).success, JSON.stringify(schema)).toBe(true);
    }
  });

  it("has every route of docs/07, and no other", async () => {
    const page = readFileSync(new URL("../../../docs/07-API.md", import.meta.url), "utf8");
    const promised = [...page.matchAll(/^\| `(GET|POST) (\/v1\/[^`?]*)\??([^`]*)` \|/gm)].map(
      ([, method, path = "", query = ""]) => ({
        name: `${method} ${path.replaceAll(/:(\w+)/g, "{$1}")}`,
        query: query.split("&").flatMap((part) => part.replace("=", "") || []),
      }),
    );
    expect(promised).toHaveLength(17);
    // One is for Kireal's own services, and one is this document.
    const hidden = ["GET /v1/internal/launch", "GET /v1/openapi.json"];
    const wanted = promised.filter(({ name }) => !hidden.includes(name));
    const names = wanted.map(({ name }) => name).toSorted();
    for (const env of ["rehearsal", "staging"] as const) {
      expect(namesOf(await documentOf(api({ env }).app)).toSorted(), env).toEqual(names);
    }
    const production = await documentOf(api({ env: "production" }).app);
    expect(namesOf(production).toSorted()).toEqual(names.filter((name) => name !== "GET /v1/launch"));
    expect(JSON.stringify(production)).not.toMatch(/launch|v1\/internal/i);

    const operations = operationsOf(await documentOf(api().app));
    for (const { name, query } of wanted) {
      const parameters = operations.find((operation) => operation.name === name)?.operation.parameters ?? [];
      expect(
        parameters.map((parameter) => parameter.name),
        name,
      ).toEqual(expect.arrayContaining(query));
    }
    // Nothing else answers, except for the health checks.
    const { app } = api();
    const routes = app.routes.filter(({ method }) => method !== "ALL");
    const answering = new Set(routes.map(({ method, path }) => `${method} ${path.replaceAll(/:(\w+)/g, "{$1}")}`));
    expect([...answering].toSorted()).toEqual([...names, ...hidden, "GET /healthz", "GET /readyz"].toSorted());
  });

  it("says how long a list can be", async () => {
    const doc = await documentOf(api().app);
    for (const path of ["/v1/reports", "/v1/locks"]) {
      const limit = doc.paths[path]?.get?.parameters.find(({ name }) => name === "limit");
      expect(limit, path).toMatchObject({
        required: false,
        schema: { type: "integer", minimum: 1, maximum: 100, default: 25 },
      });
    }
  });
});

describe("the answers of the API", () => {
  /** Something of everything that this API can show. */
  beforeAll(async () => {
    const { db } = database;
    await db.insert(tokens).values({ address: TOKEN, symbol: "SEVEN", name: "Seven", decimals: 18 });
    const asked = { createdAt: new Date() };
    await db
      .insert(reports)
      .values([
        vectorRow("S1", { ...asked, checks: [{ bps: 10, pool: 0, result: "match", quoted: "1", reason: null }] }),
        vectorRow("S3", { ...asked, exitFullKnown: false, chainCheck: "unavailable" }),
      ]);
    const place = { txHash: hash(1), logIndex: 0, blockNumber: 1n, blockTime: new Date(NOW * 1000) };
    await db
      .insert(anchors)
      .values({ ...place, reportHash: HASHES.S1, token: TOKEN, byAddress: address(0xa), l2Block: 1n, first: true });
    await db.insert(locks).values(lockRow(1, { pendingBeneficiary: address(9), startAt: NOW - 100 }));
    await db
      .insert(lockEvents)
      .values({ ...place, lockId: 1n, kind: "created", account: address(0xc), amount: 1_000n });
    await db.insert(heartbeats).values({ service: "api", version: VERSION, detail: {}, at: new Date() });
    await db.insert(chainCursors).values({ stream: "v4-pools", firstBlock: 1n, nextBlock: 900n, headBlock: 999n });
    await db.insert(settings).values({
      key: "launch",
      value: {
        commit: "a".repeat(40),
        testnet: {
          state: "done",
          address: address(1),
          requiredWei: "1",
          balanceWei: "1",
          steps: [{ id: "T1", state: "done", tx: hash(1), note: "Fine", at: NOW }],
        },
        gate: { passed: false, checkedAt: null, items: [{ id: "G1", label: "One", passed: false, detail: "" }] },
        mainnet: { state: "locked", address: null, requiredWei: null, steps: [] },
      },
    });
  });

  /** One request, the route that it's for, and the status that it gets. */
  type Example = readonly [status: number, method: Method, path: string, url: string, sent?: Sent];
  const ask = (quote: unknown): Sent => ({
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ quote }),
  });
  const [REPORTS, ONE, TOKENS, LOCK] = [
    "/v1/tokens/{address}/reports",
    "/v1/reports/{hash}",
    "/v1/tokens/{address}",
    "/v1/locks/{id}",
  ];
  /** Compares real answers with the document, and gives those that it doesn't mention at all. */
  async function compare(app: App, examples: readonly Example[], doc: Document): Promise<string[]> {
    const missing: string[] = [];
    for (const [status, method, path, url, sent] of examples) {
      const name = `${method.toUpperCase()} ${path} ${status}`;
      const response = await send(app, url, sent);
      expect(response.status, name).toBe(status);
      const described = doc.paths[path]?.[method]?.responses[status];
      if (!described) {
        missing.push(name);
        continue;
      }
      const type = response.headers.get("Content-Type")?.split(";")[0];
      const body = type === "application/json" ? await response.json() : await response.text();
      const [[wanted, media] = []] = Object.entries(described.content);
      expect(type, name).toBe(wanted);
      const read = reader(doc, media?.schema ?? {}).safeParse(body);
      expect(read.error?.issues ?? [], name).toEqual([]);
    }
    return missing;
  }

  const good: readonly Example[] = [
    [200, "get", "/v1/config", "/v1/config"],
    [200, "post", REPORTS, `/v1/tokens/${TOKEN}/reports`, ask("ETH")],
    [202, "post", REPORTS, `/v1/tokens/${TOKEN}/reports`, ask("USDG")],
    [200, "get", "/v1/jobs/{id}", `/v1/jobs/${JOB}`],
    [200, "get", "/v1/reports", "/v1/reports?limit=1"],
    [200, "get", "/v1/tokens/{address}/history", `/v1/tokens/${TOKEN}/history?quote=ETH`],
    [200, "get", ONE, `/v1/reports/${HASHES.S1}`],
    [200, "get", ONE, `/v1/reports/${HASHES.S3}`],
    [200, "get", `${ONE}/snapshot`, `/v1/reports/${HASHES.S1}/snapshot`],
    [200, "get", `${ONE}/result`, `/v1/reports/${HASHES.S1}/result`],
    [200, "get", TOKENS, `/v1/tokens/${TOKEN}`],
    [200, "get", "/v1/search", "/v1/search?q=seven"],
    [200, "get", "/v1/stats", "/v1/stats"],
    [200, "get", "/v1/locks", "/v1/locks"],
    [200, "get", LOCK, "/v1/locks/1"],
    [200, "get", "/v1/status", "/v1/status"],
    [200, "get", "/v1/launch", "/v1/launch"],
  ];

  it("have the form that the document promises", async () => {
    const { app } = api();
    const doc = await documentOf(app);
    // A new route needs an example here.
    const covered = new Set(good.map(([, method, path]) => `${method.toUpperCase()} ${path}`));
    expect([...covered].toSorted()).toEqual(namesOf(doc).toSorted());
    expect(await compare(app, good, doc)).toEqual([]);
  });

  it("don't have a status that the document hides", async () => {
    const doc = await documentOf(api().app);
    const wrong: readonly Example[] = [
      [400, "post", REPORTS, `/v1/tokens/${TOKEN}/reports`, ask("BTC")],
      [400, "get", "/v1/jobs/{id}", "/v1/jobs/1"],
      [400, "get", "/v1/reports", "/v1/reports?limit=0"],
      [400, "get", "/v1/tokens/{address}/history", `/v1/tokens/${TOKEN}/history`],
      [400, "get", ONE, "/v1/reports/1"],
      [400, "get", `${ONE}/snapshot`, "/v1/reports/1/snapshot"],
      [400, "get", `${ONE}/result`, "/v1/reports/1/result"],
      [400, "get", TOKENS, "/v1/tokens/1"],
      [400, "get", "/v1/search", "/v1/search"],
      [400, "get", "/v1/locks", "/v1/locks?cursor=x"],
      [400, "get", LOCK, "/v1/locks/x"],
      [404, "get", "/v1/jobs/{id}", `/v1/jobs/${JOB.replace("1", "2")}`],
      [404, "get", ONE, `/v1/reports/${hash(1)}`],
      [404, "get", `${ONE}/snapshot`, `/v1/reports/${hash(1)}/snapshot`],
      [404, "get", `${ONE}/result`, `/v1/reports/${hash(1)}/result`],
      [404, "get", TOKENS, `/v1/tokens/${address(5)}`],
      [404, "get", LOCK, "/v1/locks/2"],
      [422, "post", REPORTS, `/v1/tokens/${USDG}/reports`, ask("USDG")],
      [422, "get", TOKENS, `/v1/tokens/${address(6)}`],
    ];
    const { app, chain } = api();
    chain.contracts.set(address(6), contract(erc20Abi, {}));
    const missing = await compare(app, wrong, doc);

    const production = api({ env: "production" }).app;
    missing.push(
      ...(await compare(production, [[404, "post", REPORTS, `/v1/tokens/${TOKEN}/reports`, ask("ETH")]], doc)),
    );
    const busy = api({ reportsPerDay: 0 }).app;
    missing.push(...(await compare(busy, [[503, "post", REPORTS, `/v1/tokens/${TOKEN}/reports`, ask("USDG")]], doc)));
    const alone = api();
    await send(alone.app, "/v1/locks");
    alone.chain.before = () => {
      throw nodeError(429, "Too Many Requests");
    };
    const unreachable: readonly Example[] = [
      [503, "get", TOKENS, `/v1/tokens/${address(5)}`],
      [503, "get", "/v1/search", `/v1/search?q=${address(5)}`],
    ];
    missing.push(...(await compare(alone.app, unreachable, doc)));

    // Every route has a limit.
    const limited = { "X-Real-IP": "203.0.113.7" };
    for (let n = 0; n < 120; n++) await send(app, "/v1/stats", { headers: limited });
    const tooMany = good.map(([, method, path, url, sent]): Example => {
      return [429, method, path, url, { ...sent, headers: { ...sent?.headers, ...limited } }];
    });
    missing.push(...(await compare(app, tooMany, doc)));
    expect([...new Set(missing)].toSorted()).toEqual([]);
  });
});

it("Kireal's own services see the same document", async () => {
  const { app } = api({ chain: { ...MAINNET, chainId: 46_630 } });
  const mine = await send(app, "/v1/openapi.json", { headers: signed("GET", "/v1/openapi.json") });
  expect(await mine.json()).toEqual(await (await send(app, "/v1/openapi.json")).json());
});
