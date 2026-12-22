import { randomBytes, randomUUID } from "node:crypto";
import { type ApiDocument, documentSchema, operationsOf, readAnswer } from "@kireal/api/document";
import { type Lock, lockSchema, pageOf, reportItem, reportSchema, statusSchema, tokenRef } from "@kireal/api/schemas";
import { locks as lockTable, reports as reportTable, settings } from "@kireal/db";
import { type Address, computeReport, type Hex, keccak256, parseResult } from "@kireal/engine";
import { jsonValue } from "@kireal/service-shared/json";
import { sleep } from "@kireal/service-shared/shutdown";
import { SIGNATURE_HEADER } from "@kireal/service-shared/signature";
import { count, desc, eq } from "drizzle-orm";
import { bytesToHex } from "viem";
import { z } from "zod";
import verdict from "../../../../engine/verdict.json" with { type: "json" };
import type { OpsContext } from "../context.ts";
import { Api, Refused } from "../lib/api.ts";
import { ensure, equal, type Suite } from "./suite.ts";

const lockPage = pageOf(lockSchema);
const reportPage = pageOf(reportItem);
const failure = z.strictObject({
  error: z.strictObject({ code: z.string(), message: z.string().min(1), requestId: z.uuid() }),
});
const SECURITY = {
  "Strict-Transport-Security": "max-age=63072000; includeSubDomains",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "Content-Security-Policy": "default-src 'none'",
};
/** Long enough to have several pages, and short enough for a database with many reports. */
const MOST_ITEMS = 300;
const random = (bytes: number) => bytesToHex(randomBytes(bytes));

/** docs/07 from the outside: the deployed API, asked over the internet. In production it only reads. */
export async function apiSuite(t: Suite, context: OpsContext): Promise<void> {
  const { chain, client, contracts, database, env, life } = context;
  const { db } = database;
  const api = new Api(context);
  const isProduction = env.APP_ENV === "production";
  const origin = new URL(env.WEB_URL).origin;
  const doc: ApiDocument = documentSchema.parse(await (await api.fetch("/v1/openapi.json")).json());

  const [newest] = (await api.get("/v1/reports?limit=1", reportPage)).items;
  if (!newest) throw new Error("There is no report yet. Another suite has to make one first");
  const { address: token } = newest.token;
  const [newestLock] = (await api.get("/v1/locks?limit=1", lockPage)).items;
  const post = (to: string, quote: unknown, init: Parameters<Api["fetch"]>[1] = {}) =>
    api.fetch(`/v1/tokens/${to}/reports`, {
      method: "POST",
      body: JSON.stringify({ quote }),
      ...init,
      headers: { "Content-Type": "application/json", ...init.headers },
    });
  /** The body of a refusal, which always has the same form. */
  const refusal = async (response: Response, what: string) => {
    const { error } = failure.parse(await response.json());
    equal(error.requestId, response.headers.get("X-Request-Id"), `${what}: the ID of the request`);
    equal(response.headers.get("Cache-Control"), "no-store", `${what}: how long to keep it`);
    ensure(!/undefined|null|\{|NaN/.test(error.message), `${what} says "${error.message}"`);
    return error;
  };

  await t.test("A1", "every answer has the form that the API's own description promises", async () => {
    const examples: Readonly<Record<string, string | undefined>> = {
      "/v1/config": "/v1/config",
      "/v1/stats": "/v1/stats",
      "/v1/status": "/v1/status",
      "/v1/launch": "/v1/launch",
      "/v1/search": `/v1/search?q=${token}`,
      "/v1/reports": "/v1/reports?limit=100",
      "/v1/reports/{hash}": `/v1/reports/${newest.hash}`,
      "/v1/reports/{hash}/snapshot": `/v1/reports/${newest.hash}/snapshot`,
      "/v1/reports/{hash}/result": `/v1/reports/${newest.hash}/result`,
      "/v1/tokens/{address}": `/v1/tokens/${token}`,
      "/v1/tokens/{address}/history": `/v1/tokens/${token}/history?quote=${newest.quote}`,
      "/v1/locks": "/v1/locks?limit=100",
      "/v1/locks/{id}": newestLock && `/v1/locks/${newestLock.id}`,
      // Nobody has asked for this one. A6 looks at real jobs.
      "/v1/jobs/{id}": `/v1/jobs/${randomUUID()}`,
    };
    equal(doc.servers, [{ url: env.PUBLIC_API_URL }], "where the API is");
    const gets = operationsOf(doc).filter(({ name }) => name.startsWith("GET"));
    equal(gets.length, Object.keys(examples).length - (isProduction ? 1 : 0), "routes that can be read");
    const seen: string[] = [];
    for (const { path } of gets) {
      const url = examples[path];
      ensure(path in examples, `There is no example for ${path}`);
      // Without locks there is nothing to show.
      if (!url) continue;
      const response = await api.fetch(url);
      // The launch page has nothing to say before the first launch.
      const isMissing = path === "/v1/jobs/{id}" || (path === "/v1/launch" && response.status === 404);
      equal(response.status, isMissing ? 404 : 200, url);
      const answer = await readAnswer(doc, "get", path, response);
      ensure(answer !== null, `${path} doesn't mention ${response.status}`);
      equal(answer.problems, [], url);
      seen.push(path);
    }
    return `${seen.length} routes`;
  });

  await t.test("A2", "a report is what its hash says, and its files never change", async () => {
    const { items } = await api.get("/v1/reports?limit=8", reportPage);
    for (const { hash } of items) {
      const report = await api.get(`/v1/reports/${hash}`, reportSchema);
      const [snapshot, result] = await Promise.all([api.file(hash, "snapshot"), api.file(hash, "result")]);
      equal([keccak256(result), keccak256(snapshot)], [hash, report.snapshotHash], "the hashes of both files");
      equal(computeReport(snapshot).hash, hash, "the hash of the report that was computed again");
      const data = parseResult(result);
      const shown = report.sizes.map(({ bps, amount, faceValue, engine, best }) => [
        bps,
        amount,
        faceValue,
        engine,
        best,
      ]);
      const wanted = data.sizes.map(({ bps, amount, faceValue, sold, out, legs, best }, i) => [
        bps,
        String(amount),
        String(faceValue),
        {
          sold: String(sold),
          out: String(out),
          legs: legs.map((leg, j) => ({
            pool: leg.pool,
            sold: String(leg.sold),
            out: String(leg.out),
            check: report.sizes[i]?.engine.legs[j]?.check,
          })),
        },
        { source: best.source, pool: best.index, out: String(best.out) },
      ]);
      equal<unknown>(shown, wanted, `the sizes of ${hash}`);
      equal([report.sellable, report.face], [String(data.sellable), String(data.face)], "the supply and its value");
      const path = `/v1/reports/${hash}/result`;
      const plain = await api.fetch(path, { headers: { "Accept-Encoding": "identity" } });
      equal(plain.headers.get("Cache-Control"), "public, max-age=31536000, immutable", "how long to keep a file");
      equal(keccak256(new Uint8Array(await plain.arrayBuffer())), hash, "the file without compression");
    }
    return `${items.length} reports`;
  });

  await t.test("A3", "what doesn't exist or makes no sense gets the right error", async () => {
    const wrong: readonly (readonly [status: number, code: string, path: string])[] = [
      [400, "BAD_REQUEST", "/v1/reports?limit=0"],
      [400, "BAD_REQUEST", "/v1/reports?limit=101"],
      [400, "BAD_REQUEST", "/v1/reports?limit=many"],
      [400, "BAD_REQUEST", "/v1/reports?cursor=x"],
      [400, "BAD_REQUEST", "/v1/reports?token=0x12"],
      [400, "BAD_REQUEST", "/v1/reports?quote=BTC"],
      [400, "BAD_REQUEST", "/v1/reports/0x12"],
      [400, "BAD_REQUEST", "/v1/reports/0x12/snapshot"],
      [400, "BAD_REQUEST", "/v1/reports/0x12/result"],
      [400, "BAD_REQUEST", "/v1/jobs/1"],
      [400, "BAD_REQUEST", "/v1/tokens/0x12"],
      [400, "BAD_REQUEST", `/v1/tokens/${token}/history`],
      [400, "BAD_REQUEST", "/v1/search"],
      [400, "BAD_REQUEST", "/v1/search?q=%20"],
      [400, "BAD_REQUEST", "/v1/search?q=%00"],
      [400, "BAD_REQUEST", `/v1/search?q=${"a".repeat(101)}`],
      [400, "BAD_REQUEST", "/v1/locks?cursor=x"],
      [400, "BAD_REQUEST", "/v1/locks?creator=me"],
      [400, "BAD_REQUEST", "/v1/locks/x"],
      [404, "NOT_FOUND", "/v1"],
      [404, "NOT_FOUND", "/v1/nothing"],
      [404, "NOT_FOUND", "/v1/config/"],
      [404, "NOT_FOUND", "/"],
      [404, "REPORT_NOT_FOUND", `/v1/reports/${random(32)}`],
      [404, "REPORT_NOT_FOUND", `/v1/reports/${random(32)}/snapshot`],
      [404, "REPORT_NOT_FOUND", `/v1/reports/${random(32)}/result`],
      [404, "JOB_NOT_FOUND", `/v1/jobs/${randomUUID()}`],
      [404, "TOKEN_NOT_FOUND", `/v1/tokens/${random(20)}`],
      [404, "LOCK_NOT_FOUND", "/v1/locks/0"],
      [404, "LOCK_NOT_FOUND", "/v1/locks/999999999999999999"],
      [404, "LOCK_NOT_FOUND", `/v1/locks/${"9".repeat(78)}`],
      [422, "NOT_ERC20", `/v1/tokens/${chain.uniswap.poolManager}`],
    ];
    for (const [status, code, path] of wrong) {
      const response = await api.fetch(path);
      equal([response.status, (await refusal(response, path)).code], [status, code], path);
    }
    // Lists that nobody is in are empty, which isn't an error.
    for (const path of [`/v1/reports?token=${random(20)}`, `/v1/locks?beneficiary=${random(20)}`]) {
      const empty = z.strictObject({ items: z.tuple([]), nextCursor: z.null() });
      await api.get(path, empty);
    }
    return `${wrong.length} errors`;
  });

  /** Every item of a list, page by page. */
  const walk = async <T extends z.ZodType>(path: string, schema: T) => {
    const items: z.output<T>[] = [];
    const page = z.object({ items: z.array(schema), nextCursor: z.string().nullable() });
    let cursor: string | null = null;
    do {
      const next: string = cursor === null ? "" : `&cursor=${encodeURIComponent(cursor)}`;
      const answer: z.output<typeof page> = await api.get(`${path}limit=37${next}`, page);
      items.push(...answer.items);
      cursor = answer.nextCursor;
      ensure(cursor === null || answer.items.length === 37, "A page before the last one isn't full");
    } while (cursor !== null && items.length < MOST_ITEMS);
    return items;
  };
  await t.test("A4", "lists show everything once, from the newest to the oldest, and can be filtered", async () => {
    const stored = await db
      .select({ hash: reportTable.hash })
      .from(reportTable)
      .orderBy(desc(reportTable.createdAt), desc(reportTable.hash))
      .limit(MOST_ITEMS);
    const listed = (await walk("/v1/reports?", reportItem)).map(({ hash }) => hash);
    // Somebody may have asked for a report since then.
    const first = Math.max(0, listed.indexOf(stored[0]?.hash as Hex));
    const both = Math.min(stored.length, listed.length - first);
    ensure(both > 0, "The list doesn't have the newest report");
    equal(
      listed.slice(first, first + both),
      stored.slice(0, both).map(({ hash }) => hash),
      "reports",
    );
    const ofToken = await walk(`/v1/reports?token=${token}&quote=${newest.quote}&`, reportItem);
    const strangers = ofToken.filter((item) => item.token.address !== token || item.quote !== newest.quote);
    equal([ofToken.length > 0, strangers.length], [true, 0], "reports of one token");

    const [hidden] = await db.select().from(settings).where(eq(settings.key, "hidden_locks"));
    const hiddenIds = z.array(z.coerce.string()).parse(hidden?.value ?? []);
    const rows = await db.select().from(lockTable).orderBy(desc(lockTable.id)).limit(MOST_ITEMS);
    const wanted = rows.map(({ id }) => String(id)).filter((id) => !hiddenIds.includes(id));
    const locks = await walk("/v1/locks?", lockSchema);
    equal(locks.map(({ id }) => id).slice(0, wanted.length), wanted.slice(0, locks.length), "locks");
    const middle = rows.at(Math.floor(rows.length / 2));
    if (middle) {
      for (const [name, column, key] of [
        ["token", lockTable.token, middle.token],
        ["creator", lockTable.creator, middle.creator],
      ] as const) {
        const found: Lock[] = await walk(`/v1/locks?${name}=${key}&`, lockSchema);
        const all = await db.select({ count: count() }).from(lockTable).where(eq(column, key));
        equal(found.length >= Math.min(MOST_ITEMS, all[0]?.count ?? 0), true, `locks of one ${name}`);
      }
      const owned = await walk(`/v1/locks?beneficiary=${middle.beneficiary}&`, lockSchema);
      const others = owned.filter((lock) => ![lock.beneficiary, lock.pendingBeneficiary].includes(middle.beneficiary));
      equal([owned.length > 0, others.length], [true, 0], "locks of one beneficiary");
    }
    return `${both} reports and ${locks.length} locks`;
  });

  await t.test("A5", "it knows its network, and says truthfully how it is", async () => {
    const config = (await (await api.fetch("/v1/config")).json()) as Record<string, unknown>;
    const codes = await Promise.all(Object.values(contracts).map((address) => client.getCode({ address })));
    const contractsReady = codes.every((code) => code !== undefined);
    const wanted = {
      env: env.APP_ENV,
      chainId: await client.getChainId(),
      contracts,
      uniswap: chain.uniswap,
      contractsReady,
    };
    for (const [key, value] of Object.entries(wanted)) equal<unknown>(config[key], jsonValue(value), key);
    ensure(contractsReady || config.locksOpen === false, "Locks are open without contracts");

    const status = await api.get("/v1/status", statusSchema);
    const states = Object.fromEntries(status.services.map(({ name, state }) => [name, state]));
    equal(states, { api: "ok", indexer: "ok", reporter: "ok" }, "the services");
    equal([status.overall, status.chainId, status.v4IndexPercent], ["operational", chain.chainId, 100], "the status");
    equal<unknown>(status.engine, verdict, "what is proved about the engine");
    const block = await client.getBlock({ blockNumber: BigInt(status.latestBlock ?? 0) });
    const { timestamp } = await client.getBlock();
    ensure(timestamp - block.timestamp < 60n, `Block ${block.number} isn't the latest one any more`);
    return `block ${block.number}, version ${config.version}, commit ${String(config.commit).slice(0, 7)}`;
  });

  if (!isProduction) {
    await t.test("A6", "two requests at once share one job, which says how it ended", async () => {
      const answers = await Promise.all([post(token, newest.quote), post(token, newest.quote)]);
      const [one, two] = await Promise.all(answers.map((answer) => answer.json()));
      equal(one, two, "the answers to two requests at once");
      const { hash, jobId } = z.object({ hash: z.string().optional(), jobId: z.string().optional() }).parse(one);
      const made = hash ?? (await api.wait(jobId as string));
      const page = await api.get(`/v1/reports?token=${token}&quote=${newest.quote}&limit=5`, reportPage);
      ensure(
        page.items.some((item) => item.hash === made),
        "The new report isn't in the list",
      );
      const nobody = z.object({ jobId: z.string() }).parse(await (await post(random(20), "ETH")).json());
      const error = await api.wait(nobody.jobId).catch((error: unknown) => error);
      ensure(error instanceof Refused && error.code === "TOKEN_NOT_FOUND", `An address without a token got ${error}`);
      const answer = await readAnswer(doc, "get", "/v1/jobs/{id}", await api.fetch(`/v1/jobs/${nobody.jobId}`));
      equal(answer?.problems, [], "the job that failed");
      return hash ? "there was a new report already" : "one job";
    });
  }

  await t.test("A7", "a search finds tokens by address, symbol and name, and takes any text", async () => {
    const find = async (q: string) =>
      (await api.get(`/v1/search?q=${encodeURIComponent(q)}`, z.object({ items: z.array(tokenRef) }))).items;
    for (const q of [token, `0x${token.slice(2).toUpperCase()}`, ` ${token} `]) {
      equal(
        (await find(q)).map(({ address }) => address),
        [token],
        `the search for "${q}"`,
      );
    }
    equal(await find(random(20)), [], "the search for an address without a token");
    const { symbol, name } = newest.token;
    for (const text of [symbol, name].filter((text) => text !== null)) {
      const wanted = text.toLowerCase();
      const found = await find(text.toUpperCase());
      const isLike = (token: (typeof found)[number]) =>
        [token.symbol, token.name].some((own) => own?.toLowerCase().includes(wanted));
      ensure(found.length > 0 && found.some(isLike), `Nothing was found for "${text}"`);
    }
    // Without an explorer, all results come from Kireal's own table, where none of these is a wildcard.
    const strange = ["%", "_", "%%", "\\", "'", "';--", '"', "<b>", "\u202e", "🙂", "é", "a".repeat(100)];
    for (const q of strange) {
      const found = await find(q);
      if (env.EXPLORER_API_URL) continue;
      const others = found.filter(({ symbol, name }) => !`${symbol}\n${name}`.toLowerCase().includes(q.toLowerCase()));
      equal(others, [], `the search for "${q}"`);
    }
    return `"${symbol}" and ${strange.length} strange texts`;
  });

  await t.test("A8", "other sites may read, and only Kireal's own may ask for a report", async () => {
    const other = "https://example.org";
    const preflight = async (from: string, method: string) => {
      const headers = { Origin: from, "Access-Control-Request-Method": method };
      const response = await api.fetch(`/v1/tokens/${token}/reports`, { method: "OPTIONS", headers, signed: false });
      return response.headers.get("Access-Control-Allow-Methods");
    };
    equal(
      await Promise.all([preflight(other, "GET"), preflight(origin, "POST"), preflight(other, "POST")]),
      ["GET", "POST", null],
      "what browsers may do",
    );
    const read = await api.fetch("/v1/stats", { headers: { Origin: other }, signed: false });
    equal(read.headers.get("Access-Control-Allow-Origin"), "*", "who may read");

    const refused: readonly (readonly [string, number, Promise<Response>])[] = [
      ["a request from another site", 400, post(token, "ETH", { headers: { Origin: other } })],
      ["an unknown asset", 400, post(token, "BTC")],
      ["a body that isn't JSON", 400, post(token, "ETH", { body: "{" })],
      ["no body", 400, post(token, "ETH", { body: "" })],
      ["a form", 400, post(token, "ETH", { headers: { "Content-Type": "application/x-www-form-urlencoded" } })],
      [
        "a body of 5,000 bytes",
        400,
        post(token, "ETH", { body: JSON.stringify({ quote: "ETH", x: "x".repeat(5_000) }) }),
      ],
      ["another method", 404, api.fetch(`/v1/reports/${newest.hash}`, { method: "DELETE" })],
      ["a route for Kireal's services", 404, api.fetch("/v1/internal/launch", { signed: false })],
      [
        "a wrong signature",
        404,
        api.fetch("/v1/internal/launch", { signed: false, headers: { [SIGNATURE_HEADER]: `1.${"0".repeat(64)}` } }),
      ],
    ];
    for (const [what, status, sent] of refused) {
      const response = await sent;
      equal(response.status, status, what);
      await refusal(response, what);
      for (const [name, value] of Object.entries(SECURITY))
        equal(response.headers.get(name), value, `${name} of ${what}`);
    }
    for (const [name, value] of Object.entries(SECURITY)) equal(read.headers.get(name), value, name);
    if (isProduction) {
      equal((await api.fetch("/v1/launch")).status, 404, "the launch page's data in production");
    }
    return `${refused.length} requests refused`;
  });

  // The last one, because it leaves nothing for other visitors from here for up to a minute.
  await t.test("A9", "a visitor who asks too much has to wait, and nobody else", async () => {
    const wait = (response: Response) => Number(response.headers.get("Retry-After"));
    const { siteOpen } = z.object({ siteOpen: z.boolean() }).parse(await (await api.fetch("/v1/config")).json());
    if (!siteOpen) {
      equal((await post(random(20), "ETH", { signed: false })).status, 404, "a report before the site opens");
    } else if (!isProduction) {
      const asked = await Promise.all(
        Array.from({ length: 7 }, () => post(random(20) as Address, "ETH", { signed: false })),
      );
      const refused = asked.filter(({ status }) => status === 429);
      equal(new Set(asked.map(({ status }) => status)), new Set([202, 429]), "the answers to seven requests");
      ensure(refused.length >= 1, "The seventh report in a minute was accepted");
      for (const response of refused) {
        equal((await refusal(response, "too many reports")).code, "RATE_LIMITED", "too many reports");
        ensure(wait(response) >= 1 && wait(response) <= 60, `Too many reports: wait for ${wait(response)} seconds`);
      }
    }
    // Names that a visitor could give themselves.
    const disguised = () => ({
      "X-Real-IP": `203.0.113.${Math.floor(Math.random() * 255)}`,
      "X-Forwarded-For": "8.8.8.8",
    });
    let answered = 0;
    let refused: Response | undefined;
    while (!refused && answered <= 120) {
      const asked = await Promise.all(
        Array.from({ length: 20 }, () => api.fetch("/v1/stats", { signed: false, headers: disguised() })),
      );
      answered += asked.filter(({ status }) => status === 200).length;
      refused = asked.find(({ status }) => status !== 200);
    }
    ensure(refused?.status === 429 && answered <= 120, `${answered} requests in a minute were answered`);
    const seconds = wait(refused);
    const { message } = await refusal(refused, "too many requests");
    equal(message, `Too many requests. Try again in ${seconds} seconds.`, "what a visitor reads");
    equal((await api.fetch("/v1/stats")).status, 200, "a request from Kireal's own services");
    equal((await api.fetch("/readyz", { signed: false })).status, 200, "the health check");
    await sleep(seconds * 1_000 + 500, life.signal);
    equal((await api.fetch("/v1/stats", { signed: false })).status, 200, `after ${seconds} seconds`);
    return `${answered} answers, then a pause of ${seconds} seconds`;
  });
}
