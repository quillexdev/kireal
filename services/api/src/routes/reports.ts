import { promisify } from "node:util";
import { gunzip } from "node:zlib";
import { createRoute, type OpenAPIHono, z } from "@hono/zod-openapi";
import { quoteAssets, quoteTokens } from "@kireal/chain";
import { type ChainCheck, reportFailures, reportStages, reports } from "@kireal/db";
import { type Address, type Hex, KirealError } from "@kireal/engine";
import { memo } from "@kireal/service-shared/memo";
import type { ReportJob } from "@kireal/service-shared/queue";
import { and, desc, eq, sql } from "drizzle-orm";
import type { TypedResponse } from "hono";
import type { AppContext, AppEnv } from "../context.ts";
import { describeApiError } from "../errors.ts";
import { clientOf, RateLimiter } from "../middleware/limits.ts";
import { addressInput, answer, failures, hashInput, inJson, paging } from "../openapi.ts";
import { heavy } from "../pace.ts";
import { newestHash, readReport, unix } from "../report.ts";
import { asset, hash, historyPoint, type Job, jobSchema, pageOf, reportItem, reportSchema } from "../schemas.ts";

const decompress = promisify(gunzip);
/** A report that is younger than this is given to everybody who asks (docs/07 section 2). */
const FRESH_SECONDS = 30;
/** Large reports are given to everybody for longer, so that those of one token can't fill the database. */
const BYTES_PER_SECOND = 600;
const REPORTS_PER_MINUTE = 6;
/** Points of the history chart, spread over the whole time that there have been reports. */
const HISTORY_POINTS = 200;

const immutable = "public, max-age=31536000, immutable";
/** Lists change with every report. A report itself never does, but its anchors, its check and a correction can. */
const brief = "public, max-age=10";

const byHash = z.object({ hash: hashInput });
const byToken = z.object({ address: addressInput });
const file = (description: string) => ({
  200: { description, content: { "text/plain": { schema: z.string() } } },
});

const askRoute = createRoute({
  method: "post",
  path: "/v1/tokens/{address}/reports",
  summary: "Ask for a report",
  description:
    "Gives the hash of a report from the last 30 seconds, or the ID of the job that makes a new one. Reports that take more than 18 kB count as new for longer: one second for every 600 bytes.",
  request: {
    params: byToken,
    body: { required: true, content: inJson(z.object({ quote: asset })) },
  },
  responses: {
    ...answer("There is a new one already", z.object({ hash })),
    202: { description: "It's being made", content: inJson(z.object({ jobId: z.string() })) },
    ...failures,
  },
});
const jobRoute = createRoute({
  method: "get",
  path: "/v1/jobs/{id}",
  summary: "How far a requested report is",
  request: { params: z.object({ id: z.uuid() }) },
  responses: { ...answer("OK", jobSchema), ...failures },
});
const listRoute = createRoute({
  method: "get",
  path: "/v1/reports",
  summary: "Reports, the newest first",
  request: { query: z.object({ token: addressInput.optional(), quote: asset.optional(), ...paging }) },
  responses: { ...answer("OK", pageOf(reportItem)), ...failures },
});
const historyRoute = createRoute({
  method: "get",
  path: "/v1/tokens/{address}/history",
  summary: "How a token's reports changed over time",
  description: `At most ${HISTORY_POINTS} reports, the oldest first, spread evenly over the time since the first one.`,
  request: { params: byToken, query: z.object({ quote: asset }) },
  responses: { ...answer("OK", z.object({ items: z.array(historyPoint) })), ...failures },
});
const oneRoute = createRoute({
  method: "get",
  path: "/v1/reports/{hash}",
  summary: "One report",
  request: { params: byHash },
  responses: { ...answer("OK", reportSchema), ...failures },
});
const snapshotRoute = createRoute({
  method: "get",
  path: "/v1/reports/{hash}/snapshot",
  summary: "Every input of a report",
  description: "The file `kireal-snapshot,1`. Kireal's engine turns it into the result file.",
  request: { params: byHash },
  responses: { ...file("The snapshot file"), ...failures },
});
const resultRoute = createRoute({
  method: "get",
  path: "/v1/reports/{hash}/result",
  summary: "The report as the engines wrote it",
  description: "The file `kireal-result,1`. The hash of the report is the keccak256 of these bytes.",
  request: { params: byHash },
  responses: { ...file("The result file"), ...failures },
});

export function reportRoutes(app: OpenAPIHono<AppEnv>, context: AppContext): void {
  const { chain, db, queue, settings } = context;
  const requests = new RateLimiter(REPORTS_PER_MINUTE);

  const size = sql`octet_length(${reports.snapshotGzip}) + octet_length(${reports.resultGzip})`;
  /** Whether today's reports, or all of them together, leave no room for another one. */
  const full = memo({ ttlMs: 5_000 }, async () => {
    const today = sql`date_trunc('day', now(), 'UTC')`;
    const { rows } = await db.execute<{ full: boolean }>(sql`
      with made as (select count(*) as count, coalesce(sum(${size}), 0) as bytes from ${reports}
          where ${reports.createdAt} >= ${today}),
        failed as (select count(*) as count from ${reportFailures} where ${reportFailures.at} >= ${today})
      select made.count + failed.count >= ${context.reportsPerDay} or made.bytes >= ${context.bytesPerDay}
        or pg_database_size(current_database()) >= ${context.databaseLimit} as full
      from made, failed`);
    return rows[0]?.full ?? false;
  });

  /** The newest report, if it still counts as new. */
  const freshReport = async ({ token, quote }: ReportJob): Promise<Hex | null> => {
    const { rows } = await db.execute<{ hash: Hex }>(sql`
      select hash from (
        select ${reports.hash}, ${reports.createdAt}, ${reports.blockNumber}, ${size} as size from ${reports}
        where ${reports.token} = ${token} and ${reports.quote} = ${quote} order by ${reports.blockNumber} desc limit 10
      ) as newest
      where created_at > now() - make_interval(secs => greatest(${FRESH_SECONDS}::int, size / ${BYTES_PER_SECOND}::int))
      order by block_number desc limit 1`);
    return rows[0]?.hash ?? null;
  };
  type Found = { readonly hash: Hex } | { readonly jobId: string };
  /**
   * The job that already makes a report, or the report. The reporter stores a report before it ends its job. So if no job
   * is running any more, its report is there, as long as somebody looks in this order.
   */
  const existing = async (job: ReportJob): Promise<Found | null> => {
    const jobId = await queue.running(job);
    if (jobId !== null) return { jobId };
    const hash = await freshReport(job);
    return hash === null ? null : { hash };
  };
  /**
   * Finds or makes the job for a report. Equal requests share one answer. Otherwise, one of them could make a second job
   * after another one's has already finished.
   */
  const jobOrReport = memo<Found>({ ttlMs: 0, max: 1_000 }, async (wanted) => {
    const job = JSON.parse(wanted) as ReportJob;
    return (await existing(job)) ?? { jobId: await queue.request(job) };
  });
  /** Only what needs new work counts for the client's minute (D-56). */
  const newWork = async (job: ReportJob, client: string | null): Promise<Found> => {
    if (await full()) throw new KirealError("REPORTS_BUSY");
    return jobOrReport(JSON.stringify(job), () => {
      if (client !== null) requests.take(client);
    });
  };

  app.openapi(askRoute, async (c) => {
    const { address: token } = c.req.valid("param");
    const { quote } = c.req.valid("json");
    // Until the site opens, only Kireal's own checks make reports.
    if (!c.get("signed") && !(await settings()).siteOpen) throw new KirealError("NOT_FOUND");
    if (!quoteAssets(chain.uniswap).includes(quote) || quoteTokens(chain.uniswap, quote).includes(token)) {
      throw new KirealError("NO_POOLS", { quote });
    }
    c.header("Cache-Control", "no-store");
    const job: ReportJob = { token, quote };
    const hash = await freshReport(job);
    if (hash !== null) return c.json({ hash }, 200);

    const found = (await existing(job)) ?? (await newWork(job, c.get("signed") ? null : clientOf(c)));
    return "hash" in found ? c.json(found, 200) : c.json(found, 202);
  });

  app.openapi(jobRoute, async (c) => {
    const { id } = c.req.valid("param");
    const job = await queue.find(id);
    if (!job) throw new KirealError("JOB_NOT_FOUND");
    c.header("Cache-Control", "no-store");
    const [stage] = await db.select().from(reportStages).where(eq(reportStages.jobId, id));
    const blockNumber = stage?.blockNumber === undefined || stage.blockNumber === null ? null : `${stage.blockNumber}`;
    const say = (part: Pick<Job, "state"> & Partial<Job>) =>
      c.json({ id, blockNumber, hash: null, error: null, ...part }, 200);
    const failed = (
      code: Parameters<typeof describeApiError>[0],
      detail: Parameters<typeof describeApiError>[2] = {},
    ) => {
      const { message } = describeApiError(code, c.get("requestId"), detail).body.error;
      const v2Pair = typeof detail.v2Pair === "string" ? (detail.v2Pair as Hex) : null;
      return say({ state: "failed", error: { code, message, v2Pair } });
    };
    if (job.state === "waiting") return say({ state: "queued", blockNumber: null });
    if (job.state === "running") return say({ state: stage?.stage ?? "reading" });
    if (job.state === "lost" || !job.outcome) return failed("INTERNAL");
    if ("hash" in job.outcome) return say({ state: "done", hash: job.outcome.hash });
    return failed(job.outcome.error.code, job.outcome.error.detail);
  });

  app.openapi(listRoute, async (c) => {
    const { token, quote, limit, cursor } = c.req.valid("query");
    // Postgres keeps microseconds, which a Date would lose.
    const micros = sql<string>`(extract(epoch from ${reports.createdAt}) * 1000000)::bigint`;
    const [, time, last] = /^(\d{1,17})-(0x[0-9a-f]{64})$/.exec(cursor ?? "") ?? [];
    if (cursor !== undefined && last === undefined) throw new KirealError("BAD_REQUEST");
    const rows = await db
      .select({
        hash: reports.hash,
        token: reports.token,
        quote: reports.quote,
        blockNumber: reports.blockNumber,
        blockTime: reports.blockTime,
        sellable: reports.sellable,
        face: reports.face,
        exitFull: reports.exitFull,
        exitFullKnown: reports.exitFullKnown,
        chainCheck: reports.chainCheck,
        correction: reports.correction,
        createdAt: reports.createdAt,
        micros,
        symbol: sql<string | null>`${reports.meta} ->> 'symbol'`,
        name: sql<string | null>`${reports.meta} ->> 'name'`,
        decimals: sql<number>`(${reports.meta} ->> 'decimals')::int`,
      })
      .from(reports)
      .where(
        and(
          token && eq(reports.token, token),
          quote && eq(reports.quote, quote),
          last === undefined
            ? undefined
            : sql`(${reports.createdAt}, ${reports.hash}) < ('epoch'::timestamptz + ${time}::bigint * interval '1 microsecond', ${last})`,
        ),
      )
      .orderBy(desc(reports.createdAt), desc(reports.hash))
      .limit(limit + 1);
    const page = rows.slice(0, limit);
    const end = page.at(-1);
    c.header("Cache-Control", brief);
    return c.json(
      {
        items: page.map((row) => ({
          hash: row.hash,
          token: { address: row.token, symbol: row.symbol, name: row.name, decimals: row.decimals },
          quote: row.quote,
          blockNumber: String(row.blockNumber),
          blockTime: row.blockTime,
          sellable: String(row.sellable),
          face: String(row.face),
          exitFull: row.exitFullKnown ? String(row.exitFull) : null,
          chainCheck: row.chainCheck,
          correction: row.correction,
          createdAt: unix(row.createdAt),
        })),
        nextCursor: rows.length > limit && end ? `${end.micros}-${end.hash}` : null,
      },
      200,
    );
  });

  // All reports of a token have to be looked at, so nobody does that again before there is a new one. The rest that can
  // change in them is a correction or a better check, and those can wait for half a minute.
  const history = memo({ ttlMs: 30_000, max: 1_000 }, async (key) => {
    const [token, quote] = key.split(":") as [Address, "ETH" | "USDG"];
    const time = reports.blockTime;
    const { rows } = await heavy(() =>
      db.execute<{
        hash: Hex;
        block: string;
        time: string;
        face: string;
        exit: string | null;
        checked: ChainCheck;
        correction: string | null;
      }>(sql`
        with mine as (
          select ${reports.hash} as hash, ${time} as time, ${reports.face}::text as face, ${reports.blockNumber} as block,
            case when ${reports.exitFullKnown} then ${reports.exitFull}::text end as exit,
            ${reports.chainCheck} as checked, ${reports.correction} as correction,
            (${time} - min(${time}) over ()) * ${HISTORY_POINTS} / (max(${time}) over () - min(${time}) over () + 1) as part
          from ${reports} where ${reports.token} = ${token} and ${reports.quote} = ${quote})
        select distinct on (part) hash, block, time, face, exit, checked, correction from mine
        order by part, case when part = 0 then block end, block desc`),
    );
    return rows.map(({ block, time, exit, checked, ...row }) => ({
      ...row,
      blockNumber: block,
      blockTime: Number(time),
      exitFull: exit,
      chainCheck: checked,
    }));
  });
  app.openapi(historyRoute, async (c) => {
    const { address } = c.req.valid("param");
    const { quote } = c.req.valid("query");
    const newest = await newestHash(db, address, quote);
    // People see it below a report that they may have just asked for, and it has to end with that one.
    c.header("Cache-Control", "no-cache");
    return c.json({ items: newest === null ? [] : await history(`${address}:${quote}:${newest}`) }, 200);
  });

  app.openapi(oneRoute, async (c) => {
    const report = await readReport(db, c.req.valid("param").hash);
    if (!report) throw new KirealError("REPORT_NOT_FOUND");
    c.header("Cache-Control", brief);
    return c.json(report, 200);
  });

  const files = [
    [snapshotRoute, reports.snapshotGzip],
    [resultRoute, reports.resultGzip],
  ] as const;
  for (const [route, column] of files) {
    app.openapi(route, async (c) => {
      const [row] = await db
        .select({ gzip: column })
        .from(reports)
        .where(eq(reports.hash, c.req.valid("param").hash));
      if (!row) throw new KirealError("REPORT_NOT_FOUND");
      c.header("Cache-Control", immutable);
      c.header("Content-Type", "text/plain; charset=utf-8");
      c.header("Vary", "Accept-Encoding");
      // It's stored compressed, so almost every reader can have it as it is.
      const packed = /\bgzip\b(?!\s*;\s*q=0(\.0*)?\s*(,|$))/.test(c.req.header("Accept-Encoding") ?? "");
      if (packed) c.header("Content-Encoding", "gzip");
      const bytes = packed ? row.gzip : await decompress(row.gzip);
      // For the types it's text. Hono would only encode a string.
      return c.body(new Uint8Array(bytes), 200) as Response as Response & TypedResponse<string, 200, "text">;
    });
  }
}
